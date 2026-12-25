import {
  formatBookingAmountAscii,
  formatBookingAmountDisplay,
  formatBookingPaymentStatusLabel,
  normalizeBookingFoodSelections,
  selectCanonicalGroupBookingLead,
} from '../utils/bookingEnhancements.ts';

/**
 * Printer Service — RD Dashboard
 * Supports KP206B-UB 58mm ESC/POS Thermal Printer (Bluetooth / USB)
 * & Universal 58mm System Print Fallback.
 *
 * Direct printing sends raw ESC/POS bytes, with no print dialog:
 *   - Bluetooth LE                         → Web Bluetooth (Chrome/Edge desktop, Chrome Android)
 *   - Bluetooth Classic (paired, SPP)      → Web Serial (Chrome/Edge desktop 117+, recent Chrome Android)
 *   - USB                                  → WebUSB (Android, or desktop when no OS driver holds the printer)
 *   - USB serial / COM port                → Web Serial
 * Every direct method needs a secure page (https:// or localhost).
 * Any other method, or a failed direct print, opens the browser's 58mm print dialog.
 *
 * Line width: 32 characters (58mm paper, Font A).
 */

export type PrinterConnectionType = 'BROWSER' | 'BLUETOOTH' | 'NETWORK' | 'USB';
export type DirectPrinterKind = 'ble' | 'serial' | 'usb';

export interface NetworkPrinterConfig {
  ip: string;
  port: number;
}

export interface PrinterTicketLine {
  text: string;
  align?: 'left' | 'center' | 'right';
  bold?: boolean;
  doubleHeight?: boolean;
  /** Double width and height: at most 16 characters fit on one line. */
  large?: boolean;
}

export interface PrinterDeviceState {
  isSupported: boolean;
  isConnected: boolean;
  deviceName?: string;
  error?: string;
  connectionType: PrinterConnectionType;
  networkConfig: NetworkPrinterConfig;
}

export interface PrinterCapabilities {
  secureContext: boolean;
  ble: boolean;
  serial: boolean;
  usb: boolean;
}

export interface PrinterConnectResult {
  success: boolean;
  error?: string;
}

interface DirectTransport {
  kind: DirectPrinterKind;
  name: string;
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export interface GroupSessionTicketData {
  customerName: string;
  customerPhone?: string;
  tokenDisplay?: string;
  mode: 'REGULAR' | 'OPEN_TIMER';
  totalPlayers: number;
  durationMinutes?: number;
  startTimeIso?: string;
  endTimeIso?: string;
  setups: Array<{
    name: string;
    players: number;
    platform?: string;
  }>;
}

export interface AdvanceBookingBillData {
  bookingId: string;
  tokenDisplay?: string;
  customerName: string;
  customerPhone?: string;
  dateFormatted: string;
  startTimeFormatted: string;
  endTimeFormatted: string;
  setups: Array<{ name: string; players: number }>;
  totalPlayers: number;
  totalSetups: number;
  status: string;
  foodItems?: Array<{ name: string; quantity: number }>;
  paymentStatus?: 'PAID' | 'UNPAID';
  paidAmountInr?: number | null;
}

const STORAGE_KEY_CONN_TYPE = 'rd_printer_connection_type';
const STORAGE_KEY_NET_IP = 'rd_printer_network_ip';
const STORAGE_KEY_NET_PORT = 'rd_printer_network_port';
const STORAGE_KEY_DIRECT_KIND = 'rd_printer_direct_kind';

const LINE_WIDTH = 32;
const DIVIDER = '-'.repeat(LINE_WIDTH);
const DOUBLE_DIVIDER = '='.repeat(LINE_WIDTH);

/** Serial Port Profile: the service Bluetooth Classic receipt printers expose. */
const BLUETOOTH_SPP_UUID = '00001101-0000-1000-8000-00805f9b34fb';

/** BLE services used by thermal printer modules, mapped to their print (write) characteristic. */
const BLE_PRINT_CHARACTERISTICS: Record<string, string> = {
  '000018f0-0000-1000-8000-00805f9b34fb': '00002af1-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2': 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455': '49535343-8841-43f4-a8d4-ecbe34729bb3',
  '0000ff00-0000-1000-8000-00805f9b34fb': '0000ff02-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb': '0000ffe1-0000-1000-8000-00805f9b34fb',
  '0000fff0-0000-1000-8000-00805f9b34fb': '0000fff2-0000-1000-8000-00805f9b34fb',
  '0000ae30-0000-1000-8000-00805f9b34fb': '0000ae01-0000-1000-8000-00805f9b34fb',
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e': '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
};

/** 20 bytes fits the smallest BLE packet (MTU 23 - 3), so every printer module accepts it. */
const BLE_CHUNK_SIZE = 20;
const RECONNECT_TIMEOUT_MS = 8000;

const UNSUPPORTED_MESSAGE: Record<DirectPrinterKind, string> = {
  ble: 'This browser cannot use Bluetooth LE printers. Use Chrome or Edge (iPhone and Firefox are not supported).',
  serial: 'This browser cannot open paired Bluetooth / serial printers. Use Chrome or Edge on a computer, or an up-to-date Chrome on Android.',
  usb: 'This browser cannot open USB printers. Use Chrome or Edge, or choose "Universal 58mm" to print through the system printer driver.',
};

function escapeHtml(str: unknown): string {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/** Thermal printers use a single-byte code page, so only plain ASCII is sent. */
export function toPrinterText(text: string): string {
  return text
    .replace(/[  ]/g, ' ')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\x20-\x7e]/g, '?');
}

/** Left and right text on one 32-character line, e.g. "PS5 Station 1                4P". */
export function row(left: string, right: string): string {
  const l = toPrinterText(left);
  const r = toPrinterText(right);
  const gap = LINE_WIDTH - l.length - r.length;
  return gap > 0 ? l + ' '.repeat(gap) + r : `${l} ${r}`;
}

function when(condition: unknown, ...lines: PrinterTicketLine[]): PrinterTicketLine[] {
  return condition ? lines : [];
}

function formatDuration(minutes?: number): string {
  if (!minutes) return 'Open';
  return minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`;
}

function formatBookingTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(err: unknown, fallback: string): string {
  const message = (err as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : fallback;
}

async function findBlePrintCharacteristic(server: any): Promise<any | null> {
  const services: any[] = await server.getPrimaryServices().catch(() => []);
  let anyWritable: any = null;
  for (const service of services) {
    const characteristics: any[] = await service.getCharacteristics().catch(() => []);
    for (const characteristic of characteristics) {
      if (!characteristic.properties.write && !characteristic.properties.writeWithoutResponse) continue;
      if (BLE_PRINT_CHARACTERISTICS[service.uuid] === characteristic.uuid) return characteristic;
      anyWritable ??= characteristic;
    }
  }
  return anyWritable;
}

function findUsbPrinterEndpoint(configuration: any): { interfaceNumber: number; alternateSetting: number; endpointNumber: number } | null {
  let anyBulkOut: { interfaceNumber: number; alternateSetting: number; endpointNumber: number } | null = null;
  for (const usbInterface of configuration?.interfaces ?? []) {
    for (const alternate of usbInterface.alternates) {
      const out = alternate.endpoints.find((endpoint: any) => endpoint.direction === 'out' && endpoint.type === 'bulk');
      if (!out) continue;
      const match = {
        interfaceNumber: usbInterface.interfaceNumber,
        alternateSetting: alternate.alternateSetting,
        endpointNumber: out.endpointNumber,
      };
      if (alternate.interfaceClass === 7) return match; // USB printer class
      anyBulkOut ??= match;
    }
  }
  return anyBulkOut;
}

export function groupSessionLines(data: GroupSessionTicketData): PrinterTicketLine[] {
  const isRegular = data.mode === 'REGULAR';
  return [
    { text: 'RD GAME ZONE', align: 'center', large: true },
    { text: 'NO GAMER NO ENTRY', align: 'center', bold: true },
    { text: 'SESSION RECEIPT', align: 'center', bold: true },
    { text: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }), align: 'center' },
    { text: DIVIDER },
    ...when(data.tokenDisplay, { text: data.tokenDisplay ?? '', align: 'center', large: true }),
    { text: `Customer: ${data.customerName}` },
    ...when(data.customerPhone, { text: `Phone: ${data.customerPhone}` }),
    { text: `Mode: ${data.mode}${isRegular ? ` (${formatDuration(data.durationMinutes)})` : ' (Staff Closed)'}` },
    { text: `Setups: ${data.setups.length} physical units` },
    { text: `Total Players: ${data.totalPlayers} Players` },
    { text: DIVIDER },
    { text: row('Setup', 'Players'), bold: true },
    ...data.setups.map((s) => ({ text: row(s.platform ? `${s.name} (${s.platform})` : s.name, `${s.players}P`) })),
    { text: DIVIDER },
    ...(isRegular
      ? ['* Fixed duration session.', '* Overtime charged at 12 mins grace.']
      : ['* OPEN TIMER: Continuous running.', '* Staff must manually end session.']
    ).map((text) => ({ text })),
    { text: '* Hard store close at 11:30 PM.' },
    { text: DOUBLE_DIVIDER },
    { text: 'THANK YOU FOR GAMING!', align: 'center', bold: true },
    { text: 'Return controllers to desk', align: 'center' },
  ];
}

export function advanceBookingLines(data: AdvanceBookingBillData): PrinterTicketLine[] {
  const foodItems = Array.isArray(data.foodItems) ? data.foodItems.filter((item) => item && item.quantity > 0) : [];
  const hasPayment = data.paymentStatus !== undefined || data.paidAmountInr !== undefined;
  return [
    { text: 'RD GAME ZONE', align: 'center', large: true },
    { text: 'NO GAMER NO ENTRY', align: 'center', bold: true },
    { text: 'ADVANCE BOOKING', align: 'center', bold: true },
    { text: DIVIDER },
    ...when(data.tokenDisplay, { text: data.tokenDisplay ?? '', align: 'center', large: true }),
    { text: `Booking ID: #${data.bookingId}` },
    { text: `Customer: ${data.customerName}`, bold: true },
    ...when(data.customerPhone, { text: `Phone: ${data.customerPhone}` }),
    { text: `Date: ${data.dateFormatted}` },
    { text: row(`Start: ${data.startTimeFormatted}`, `End: ${data.endTimeFormatted}`) },
    { text: DIVIDER },
    { text: 'SETUPS', bold: true },
    ...data.setups.map((s) => ({ text: row(s.name, `${s.players}P`), bold: true })),
    { text: DIVIDER },
    { text: row(`Players: ${data.totalPlayers}`, `Setups: ${data.totalSetups}`), bold: true },
    ...(foodItems.length > 0
      ? [
          { text: DIVIDER },
          { text: row('FOOD ORDER', 'QTY'), bold: true },
          ...foodItems.map((item) => ({ text: row(item.name, `x${item.quantity}`) })),
        ]
      : []),
    ...(hasPayment
      ? [
          { text: DIVIDER },
          { text: row('Payment Status:', formatBookingPaymentStatusLabel(data.paymentStatus)), bold: true },
          { text: row('Amount Received:', formatBookingAmountAscii(data.paidAmountInr)) },
        ]
      : []),
    { text: DIVIDER },
    { text: 'STATUS', align: 'center' },
    { text: data.status || 'CONFIRMED', align: 'center', large: true },
    { text: DIVIDER },
    { text: 'THANK YOU', align: 'center', bold: true },
    { text: 'RD GAME ZONE', align: 'center', bold: true },
  ];
}

export function bookingLines(list: any[]): PrinterTicketLine[] {
  const b = selectCanonicalGroupBookingLead(list) ?? list[0];
  const foodItems = normalizeBookingFoodSelections(b?.foodItems ?? b?.food_items);
  const paymentStatus = b?.paymentStatus ?? b?.payment_status;
  const paidAmountInr = b?.paidAmountInr ?? b?.paid_amount_inr ?? null;
  return [
    { text: 'RD GAME ZONE', align: 'center', large: true },
    { text: 'NO GAMER NO ENTRY', align: 'center', bold: true },
    { text: 'BOOKING CONFIRMATION', align: 'center' },
    { text: DIVIDER },
    ...when(b.tokenDisplay, { text: String(b.tokenDisplay ?? ''), align: 'center', large: true }),
    { text: `Customer: ${b.customerName || 'Customer'}` },
    ...when(b.customerPhone, { text: `Phone: ${String(b.customerPhone ?? '')}` }),
    { text: `Date: ${b.scheduledDate || ''}` },
    { text: DIVIDER },
    { text: row('Setup', 'Start  Players'), bold: true },
    ...list.map((item) => ({
      text: row(String(item.stationName || item.stationId), `${formatBookingTime(item.scheduledStartTime)}  ${item.playerCount}P`),
    })),
    ...(foodItems.length > 0
      ? [
          { text: DIVIDER },
          { text: row('Food Item', 'Qty'), bold: true },
          ...foodItems.map((item) => ({
            text: row(item.name, `x${item.quantity}`),
          })),
        ]
      : []),
    { text: DIVIDER },
    { text: row('Payment Status:', formatBookingPaymentStatusLabel(paymentStatus)), bold: true },
    { text: row('Amount Received:', formatBookingAmountAscii(paidAmountInr)) },
    { text: DIVIDER },
    { text: 'Please arrive 5 mins early', align: 'center' },
    { text: 'THANK YOU!', align: 'center', bold: true },
  ];
}

class PrinterService {
  private transport: DirectTransport | null = null;
  /** Kept after a BLE drop so the next print can reconnect without the device popup. */
  private lastBleDevice: any = null;
  private reconnecting: Promise<boolean> | null = null;
  private printQueue: Promise<unknown> = Promise.resolve();
  private lastError: string | undefined;
  private networkConnected = false;

  public isBluetoothSupported(): boolean {
    const caps = this.getCapabilities();
    return caps.ble || caps.serial;
  }

  public getCapabilities(): PrinterCapabilities {
    const nav: any = typeof navigator === 'undefined' ? {} : navigator;
    return {
      secureContext: typeof window !== 'undefined' && window.isSecureContext,
      ble: Boolean(nav.bluetooth),
      serial: Boolean(nav.serial),
      usb: Boolean(nav.usb),
    };
  }

  public getLastError(): string | undefined {
    return this.lastError;
  }

  public getConnectionType(): PrinterConnectionType {
    if (typeof localStorage === 'undefined') return 'BROWSER';
    const saved = localStorage.getItem(STORAGE_KEY_CONN_TYPE) as PrinterConnectionType;
    if (saved && ['BROWSER', 'BLUETOOTH', 'NETWORK', 'USB'].includes(saved)) {
      return saved;
    }
    return 'BROWSER';
  }

  public setConnectionType(type: PrinterConnectionType): void {
    if (type !== this.getConnectionType()) {
      // A printer chosen for one method must not keep printing for another.
      void this.disconnect();
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY_CONN_TYPE, type);
    }
  }

  public getNetworkConfig(): NetworkPrinterConfig {
    if (typeof localStorage === 'undefined') {
      return { ip: '192.168.1.100', port: 9100 };
    }
    const ip = localStorage.getItem(STORAGE_KEY_NET_IP) || '192.168.1.100';
    const portStr = localStorage.getItem(STORAGE_KEY_NET_PORT);
    const port = portStr ? parseInt(portStr, 10) || 9100 : 9100;
    return { ip, port };
  }

  public saveNetworkConfig(ip: string, port: number): void {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY_NET_IP, ip.trim());
      localStorage.setItem(STORAGE_KEY_NET_PORT, String(port));
    }
  }

  public getStatus(): PrinterDeviceState {
    const connType = this.getConnectionType();
    const caps = this.getCapabilities();
    let isSupported = true;
    let isConnected = false;
    let deviceName: string | undefined;

    if (connType === 'BLUETOOTH' || connType === 'USB') {
      isSupported = connType === 'BLUETOOTH' ? caps.ble || caps.serial : caps.usb || caps.serial;
      isConnected = this.transport !== null;
      deviceName = this.transport?.name;
    } else if (connType === 'NETWORK') {
      isConnected = this.networkConnected;
      const net = this.getNetworkConfig();
      deviceName = `Network (${net.ip}:${net.port})`;
    } else {
      // Browser universal print is always available
      isConnected = true;
      deviceName = 'Universal 58mm System Print';
    }

    return {
      isSupported,
      isConnected,
      deviceName,
      error: this.lastError,
      connectionType: connType,
      networkConfig: this.getNetworkConfig(),
    };
  }

  /** Bluetooth LE printer, picked in the browser's Bluetooth popup. */
  public connectBluetooth(): Promise<PrinterConnectResult> {
    return this.connect('ble', async () => {
      const device = await (navigator as any).bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: Object.keys(BLE_PRINT_CHARACTERISTICS),
      });
      return this.openBle(device);
    });
  }

  /** Bluetooth Classic printer already paired in phone/PC Bluetooth settings, or any serial (COM) printer. */
  public connectSerial(): Promise<PrinterConnectResult> {
    return this.connect('serial', async () => {
      const port = await (navigator as any).serial.requestPort({
        allowedBluetoothServiceClassIds: [BLUETOOTH_SPP_UUID],
      });
      return this.openSerial(port);
    });
  }

  /** USB printer through WebUSB. */
  public connectUsb(): Promise<PrinterConnectResult> {
    return this.connect('usb', async () => {
      // No filter: budget printers report either the USB printer class or a vendor-specific class.
      const device = await (navigator as any).usb.requestDevice({ filters: [] });
      return this.openUsb(device);
    });
  }

  /** Closes the direct printer and stops automatic reconnects. */
  public async disconnect(): Promise<void> {
    const transport = this.transport;
    this.transport = null;
    this.lastBleDevice = null;
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY_DIRECT_KIND);
    }
    await transport?.close().catch(() => {});
  }

  /**
   * Silently reopens the last direct printer (no popup), e.g. after a page
   * reload or when the printer slept. Resolves true when a printer is ready.
   */
  public reconnect(): Promise<boolean> {
    if (this.transport) return Promise.resolve(true);
    this.reconnecting ??= this.reopenLastPrinter().finally(() => {
      this.reconnecting = null;
    });
    return this.reconnecting;
  }

  private async connect(kind: DirectPrinterKind, open: () => Promise<DirectTransport>): Promise<PrinterConnectResult> {
    const caps = this.getCapabilities();
    if (!caps.secureContext) {
      return {
        success: false,
        error: 'Printer connection needs a secure page. Open the dashboard over https:// (or on localhost).',
      };
    }
    if (!caps[kind]) {
      return { success: false, error: UNSUPPORTED_MESSAGE[kind] };
    }

    await this.disconnect();
    try {
      this.transport = await open();
      this.lastError = undefined;
      localStorage.setItem(STORAGE_KEY_DIRECT_KIND, kind);
      return { success: true };
    } catch (err) {
      return { success: false, error: errorMessage(err, 'Printer connection was cancelled or failed.') };
    }
  }

  private async reopenLastPrinter(): Promise<boolean> {
    const type = this.getConnectionType();
    const kind = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY_DIRECT_KIND);
    if ((type !== 'BLUETOOTH' && type !== 'USB') || !kind) return false;

    const nav = navigator as any;
    // shortcut: reopens the first port/device this site was granted; store its identity if several printers get granted.
    const attempt = async (): Promise<DirectTransport | null> => {
      if (kind === 'serial') {
        const [port] = (await nav.serial?.getPorts()) ?? [];
        return port ? this.openSerial(port) : null;
      }
      if (kind === 'usb') {
        const [device] = (await nav.usb?.getDevices()) ?? [];
        return device ? this.openUsb(device) : null;
      }
      // Without bluetooth.getDevices() only a device picked since this page loaded can be reopened.
      const device = this.lastBleDevice ?? ((await nav.bluetooth?.getDevices?.()) ?? [])[0];
      return device ? this.openBle(device) : null;
    };

    try {
      const transport = await Promise.race([
        attempt(),
        sleep(RECONNECT_TIMEOUT_MS).then((): never => {
          throw new Error('Printer did not respond. Check that it is switched on and in range.');
        }),
      ]);
      if (transport && !this.transport) this.transport = transport;
    } catch (err) {
      this.lastError = errorMessage(err, 'Could not reconnect to the printer.');
    }
    return this.transport !== null;
  }

  /** Forgets a link that dropped, keeping the device for an automatic reconnect. */
  private release(transport: DirectTransport): void {
    if (this.transport === transport) this.transport = null;
  }

  private async openBle(device: any): Promise<DirectTransport> {
    const server = await device.gatt.connect();
    const characteristic = await findBlePrintCharacteristic(server);
    if (!characteristic) {
      device.gatt.disconnect();
      throw new Error(
        `${device.name || 'This device'} has no Bluetooth LE print service. If it is a Bluetooth Classic printer, ` +
          'pair it in your Bluetooth settings and use "Paired Bluetooth (Classic)".',
      );
    }

    const withResponse = Boolean(characteristic.properties.write);
    const transport: DirectTransport = {
      kind: 'ble',
      name: device.name || 'Bluetooth printer',
      write: async (data) => {
        for (let i = 0; i < data.length; i += BLE_CHUNK_SIZE) {
          const chunk = data.slice(i, i + BLE_CHUNK_SIZE);
          if (withResponse) {
            await characteristic.writeValueWithResponse(chunk);
          } else {
            await characteristic.writeValueWithoutResponse(chunk);
            await sleep(10); // no acknowledgement, so pace writes to avoid overflowing the printer buffer
          }
        }
      },
      close: async () => {
        if (device.gatt.connected) device.gatt.disconnect();
      },
    };
    this.lastBleDevice = device;
    device.addEventListener('gattserverdisconnected', () => this.release(transport), { once: true });
    return transport;
  }

  private async openSerial(port: any): Promise<DirectTransport> {
    // Bluetooth RFCOMM ignores the baud rate; 9600 is the ESC/POS default for wired serial.
    if (!port.writable) await port.open({ baudRate: 9600 });
    const info = port.getInfo?.() ?? {};
    const transport: DirectTransport = {
      kind: 'serial',
      name: info.bluetoothServiceClassId
        ? 'Bluetooth printer (Classic)'
        : info.usbVendorId
          ? 'USB serial printer'
          : 'Serial printer (COM port)',
      write: async (data) => {
        const writer = port.writable.getWriter();
        try {
          await writer.write(data);
        } finally {
          writer.releaseLock();
        }
      },
      close: () => port.close(),
    };
    port.addEventListener?.('disconnect', () => this.release(transport), { once: true });
    return transport;
  }

  private async openUsb(device: any): Promise<DirectTransport> {
    if (!device.opened) await device.open();
    if (!device.configuration) await device.selectConfiguration(1);
    const target = findUsbPrinterEndpoint(device.configuration);
    if (!target) {
      await device.close().catch(() => {});
      throw new Error(`${device.productName || 'This USB device'} has no printer output. Pick the receipt printer in the list.`);
    }

    try {
      await device.claimInterface(target.interfaceNumber);
      if (target.alternateSetting !== 0) {
        await device.selectAlternateInterface(target.interfaceNumber, target.alternateSetting);
      }
    } catch {
      await device.close().catch(() => {});
      throw new Error(
        "The computer's printer driver is holding this USB printer (normal on Windows). " +
          'Choose "Universal 58mm" to print through that driver, or replace the driver with WinUSB (Zadig) to print directly.',
      );
    }

    const transport: DirectTransport = {
      kind: 'usb',
      name: device.productName || 'USB printer',
      write: async (data) => {
        const result = await device.transferOut(target.endpointNumber, data);
        if (result.status !== 'ok') throw new Error(`USB transfer failed (${result.status}).`);
      },
      close: () => device.close(),
    };
    const usb = (navigator as any).usb;
    const onDisconnect = (event: any) => {
      if (event.device !== device) return;
      usb.removeEventListener('disconnect', onDisconnect);
      this.release(transport);
    };
    usb.addEventListener('disconnect', onDisconnect);
    return transport;
  }

  /**
   * Generates standard ESC/POS binary bytes for a 58mm thermal ticket.
   */
  public generateEscPos(lines: PrinterTicketLine[]): Uint8Array {
    const bytes: number[] = [0x1b, 0x40]; // ESC @: reset the printer

    for (const line of lines) {
      bytes.push(0x1b, 0x61, line.align === 'center' ? 1 : line.align === 'right' ? 2 : 0); // ESC a: align
      bytes.push(0x1b, 0x45, line.bold ? 1 : 0); // ESC E: bold
      bytes.push(0x1d, 0x21, line.large ? 0x11 : line.doubleHeight ? 0x01 : 0x00); // GS !: size
      for (const char of toPrinterText(line.text)) {
        bytes.push(char.charCodeAt(0));
      }
      bytes.push(0x0a);
    }

    // Reset styles, then ESC d 4 feeds the ticket past the tear bar. The
    // KP206B-UB has no cutter, so no cut command is sent.
    bytes.push(0x1b, 0x45, 0, 0x1d, 0x21, 0, 0x1b, 0x61, 0, 0x1b, 0x64, 4);
    return new Uint8Array(bytes);
  }

  /**
   * Sends a ticket as raw ESC/POS to the Bluetooth/USB printer, reconnecting
   * silently if needed. Resolves false (see getLastError) if it could not print.
   */
  public async printEscPos(lines: PrinterTicketLine[]): Promise<boolean> {
    this.lastError = undefined;
    if (!(await this.reconnect())) {
      this.lastError ??= 'No printer connected. Connect it in Settings → Printer.';
      return false;
    }

    const data = this.generateEscPos(lines);
    // One job at a time: interleaved writes would garble both tickets.
    const job = this.printQueue.then(() => {
      if (!this.transport) throw new Error('Printer disconnected.');
      return this.transport.write(data);
    });
    this.printQueue = job.catch(() => {});

    try {
      await job;
      return true;
    } catch (err) {
      this.lastError = errorMessage(err, 'Printing failed.');
      // Drop the broken link; the next print reconnects from scratch.
      const broken = this.transport;
      this.transport = null;
      await broken?.close().catch(() => {});
      return false;
    }
  }

  /**
   * Prints directly when Bluetooth/USB is the active method; otherwise, or if
   * that fails, opens the 58mm system print dialog. Resolves true if printed directly.
   */
  public async printTicket(title: string, html: string, lines: PrinterTicketLine[]): Promise<boolean> {
    const type = this.getConnectionType();
    if (type === 'BLUETOOTH' || type === 'USB') {
      if (await this.printEscPos(lines)) return true;
      console.warn(`[Printer] Direct print failed (${this.lastError}). Opening system print instead.`);
    }
    this.printHtml58mm(title, html);
    return false;
  }

  /** Hardware test page; the connection line describes the printer actually used. */
  public async printTestPage(): Promise<boolean> {
    await this.reconnect();
    const status = this.getStatus();
    const connection = status.connectionType === 'BROWSER'
      ? 'System print (58mm)'
      : `${status.connectionType}${status.deviceName ? ` - ${status.deviceName}` : ' (not connected)'}`;
    const timestamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

    const html = `
      <div class="center bold large">RD GAME ZONE</div>
      <div class="center">PRINTER HARDWARE TEST</div>
      <div class="center">KP206B-UB 58mm ESC/POS</div>
      <div class="double-divider"></div>
      <div>Device: KP206B-UB</div>
      <div>Paper: 58mm (32 chars)</div>
      <div>Speed: 90mm/s</div>
      <div>Connection: ${escapeHtml(connection)}</div>
      <div>Timestamp: ${escapeHtml(timestamp)}</div>
      <div class="divider"></div>
      <div class="center bold">TEST PRINT OK</div>
    `;
    const lines: PrinterTicketLine[] = [
      { text: 'RD GAME ZONE', align: 'center', large: true },
      { text: 'PRINTER HARDWARE TEST', align: 'center' },
      { text: 'KP206B-UB 58mm ESC/POS', align: 'center' },
      { text: DOUBLE_DIVIDER },
      { text: 'Device: KP206B-UB' },
      { text: 'Paper: 58mm (32 chars)' },
      { text: 'Speed: 90mm/s' },
      { text: `Connection: ${connection}` },
      { text: `Time: ${timestamp}` },
      { text: DIVIDER },
      { text: row('Left', 'Right') },
      { text: 'Bold text', bold: true },
      { text: 'Double height', doubleHeight: true },
      { text: 'TEST PRINT OK', align: 'center', large: true },
    ];
    return this.printTicket('KP206B-UB Hardware Test', html, lines);
  }

  /**
   * Universal 58mm System Print Fallback using browser printing.
   * Rendered in a hidden printable container with exact 58mm dimensions.
   */
  public printHtml58mm(ticketTitle: string, htmlContent: string): void {
    // 1. Update or create #thermal-printable-ticket in main DOM for browser print / Ctrl+P
    let printEl = document.getElementById('thermal-printable-ticket');
    if (!printEl) {
      printEl = document.createElement('div');
      printEl.id = 'thermal-printable-ticket';
      document.body.appendChild(printEl);
    }
    printEl.innerHTML = htmlContent;

    // 2. Dedicated 58mm iframe print
    const printFrame = document.createElement('iframe');
    printFrame.id = 'print-frame-58mm';
    printFrame.style.position = 'fixed';
    printFrame.style.top = '0';
    printFrame.style.left = '0';
    printFrame.style.width = '58mm';
    printFrame.style.height = '100%';
    printFrame.style.opacity = '0';
    printFrame.style.pointerEvents = 'none';
    printFrame.style.zIndex = '-1';
    printFrame.style.border = 'none';

    document.body.appendChild(printFrame);

    const doc = printFrame.contentWindow?.document;
    if (!doc) {
      window.print();
      return;
    }

    doc.open();
    doc.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <title>${escapeHtml(ticketTitle)}</title>
          <style>
            @page {
              size: 58mm auto;
              margin: 0;
            }
            *, *::before, *::after {
              box-sizing: border-box;
            }
            html, body {
              width: 58mm;
              margin: 0;
              padding: 0;
              background: #ffffff;
              color: #000000;
            }
            body {
              width: 54mm;
              margin: 0 auto;
              padding: 2mm 0;
              font-family: 'Courier New', Courier, monospace;
              font-size: 11px;
              line-height: 1.3;
              color: #000000;
            }
            .center { text-align: center; }
            .right { text-align: right; }
            .bold { font-weight: bold; }
            .large { font-size: 13px; font-weight: bold; }
            .divider { border-bottom: 1px dashed #000; margin: 6px 0; }
            .double-divider { border-bottom: 2px solid #000; margin: 6px 0; }
            .table { width: 100%; border-collapse: collapse; margin: 3px 0; table-layout: fixed; }
            .table th, .table td { text-align: left; padding: 2px 0; font-size: 10px; vertical-align: top; }
            .table th.num, .table td.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
            .tag-status { border: 1px solid #000; padding: 1px 3px; font-size: 8px; font-weight: bold; }
            .row { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; margin: 2px 0; }
            .subtext { font-size: 9.5px; color: #222; }
            .time-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 2px; font-size: 10px; margin: 2px 0; }
            .rem-line { margin-top: 3px; font-size: 10px; }
            .empty-notice { padding: 14px 0; font-weight: bold; text-align: center; }
            .rcpt { width: 100%; color: #000; box-sizing: border-box; }
            .rcpt-brand { padding-bottom: 2px; }
            .rcpt-logo-wrap { margin-bottom: 3px; }
            .rcpt-logo { width: 32px; height: 32px; object-fit: contain; border-radius: 4px; filter: grayscale(1) contrast(1.25); display: inline-block; }
            .rcpt-brand-name { font-size: 14.5px; font-weight: 900; letter-spacing: 0.5px; line-height: 1.15; }
            .rcpt-tagline { font-size: 9px; font-weight: 700; letter-spacing: 0.8px; margin-top: 2px; }
            .rcpt-doc-type { font-size: 10px; font-weight: 800; letter-spacing: 0.6px; margin-top: 3px; }
            .rcpt-section { margin: 2px 0; }
            .rcpt-sec-title { font-size: 10px; font-weight: 800; letter-spacing: 0.5px; margin-bottom: 3px; }
            .rcpt-kv { font-size: 10.5px; line-height: 1.3; }
            .rcpt-k { flex-shrink: 0; }
            .rcpt-v { text-align: right; word-break: break-word; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
            .rcpt-item-block { padding: 3px 0; border-bottom: 1px dotted #666; }
            .rcpt-item-block:last-child { border-bottom: none; padding-bottom: 1px; }
            .rcpt-line-name { font-size: 11px; font-weight: 700; line-height: 1.24; white-space: normal; word-break: break-word; overflow-wrap: anywhere; }
            .rcpt-line-pricing { margin-top: 1.5px; align-items: baseline; }
            .rcpt-line-qty { font-size: 10.5px; font-variant-numeric: tabular-nums; }
            .rcpt-line-subamt { font-size: 11px; font-weight: 700; white-space: nowrap; flex-shrink: 0; font-variant-numeric: tabular-nums; }
            .rcpt-line-amt { font-size: 12.5px; font-weight: 800; white-space: nowrap; flex-shrink: 0; font-variant-numeric: tabular-nums; }
            .rcpt-subtotal-row { font-size: 11.5px; font-weight: 700; margin: 2px 0; }
            .rcpt-grand-total { font-size: 15px; font-weight: 900; padding: 2px 0; }
            .rcpt-items-table thead th { border-bottom: 1px dotted #000; padding-bottom: 3px; font-size: 9.5px; }
            .rcpt-items-table .rcpt-col-item { width: 58%; padding-right: 4px; word-break: break-word; overflow-wrap: anywhere; }
            .rcpt-items-table .rcpt-col-qty { width: 14%; }
            .rcpt-items-table .rcpt-col-amt { width: 28%; }
            .rcpt-item-row td { padding-top: 3px; padding-bottom: 3px; border-bottom: 1px dotted #777; }
            .rcpt-item-row:last-child td { border-bottom: none; }
            .rcpt-item-name { font-size: 10px; line-height: 1.25; }
            .rcpt-item-sub { font-size: 9px; margin-top: 1px; }
            .rcpt-empty-note { padding: 2px 0; }
            .rcpt-total { font-size: 13px; padding: 2px 0; }
            .rcpt-footer { margin-top: 4px; font-size: 10.5px; font-weight: 800; letter-spacing: 0.3px; }
            /* Theme 2: Clean Receipt */
            .rcpt-theme-clean { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #24232B; }
            .rcpt-clean-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; border-bottom: 1px solid #d4d0ce; padding-bottom: 6px; margin-bottom: 7px; }
            .rcpt-clean-brand { font-size: 13px; font-weight: 800; letter-spacing: -0.2px; line-height: 1.15; }
            .rcpt-clean-tagline { font-size: 8px; font-weight: 600; color: #58423A; letter-spacing: 0.6px; margin-top: 2px; }
            .rcpt-clean-badge { font-family: 'Courier New', monospace; font-size: 8px; font-weight: 700; padding: 2px 5px; background: #F8EFE7; color: #24232B; border-radius: 3px; }
            .rcpt-clean-meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 5px 6px; background: #F8EFE7; padding: 6px; border-radius: 4px; margin-bottom: 7px; font-size: 9px; }
            .rcpt-clean-meta-span { grid-column: 1 / -1; border-top: 1px solid #e6ddd6; padding-top: 4px; }
            .rcpt-clean-meta-label { font-size: 7.5px; text-transform: uppercase; color: #58423A; font-weight: 600; letter-spacing: 0.3px; }
            .rcpt-clean-meta-strong { font-size: 10px; font-weight: 800; color: #24232B; }
            .rcpt-clean-meta-val { font-size: 9.5px; font-weight: 600; color: #24232B; word-break: break-word; }
            .rcpt-clean-meta-mono { font-family: 'Courier New', monospace; font-size: 9.5px; font-weight: 700; color: #24232B; font-variant-numeric: tabular-nums; }
            .rcpt-clean-items { border-bottom: 1px solid #d4d0ce; padding-bottom: 6px; margin-bottom: 6px; display: flex; flex-direction: column; gap: 3px; font-size: 9.5px; }
            .rcpt-clean-item-row { display: flex; justify-content: space-between; gap: 6px; }
            .rcpt-clean-amt { font-family: 'Courier New', monospace; font-weight: 700; white-space: nowrap; font-variant-numeric: tabular-nums; }
            .rcpt-clean-empty { color: #58423A; font-size: 9px; }
            .rcpt-clean-totals { display: flex; flex-direction: column; gap: 3px; font-size: 9.5px; }
            .rcpt-clean-sum-row { display: flex; justify-content: space-between; color: #58423A; }
            .rcpt-clean-grand-pill { margin-top: 4px; padding: 5px 6px; border-radius: 4px; background: #F8EFE7; display: flex; justify-content: space-between; align-items: center; }
            .rcpt-clean-grand-label { font-size: 9.5px; font-weight: 800; letter-spacing: 0.4px; }
            .rcpt-clean-grand-val { font-size: 13px; font-weight: 800; font-variant-numeric: tabular-nums; }
            .rcpt-clean-footer { margin-top: 7px; text-align: center; font-size: 8.5px; color: #58423A; font-weight: 600; }
            /* Theme 3: Compact Mini */
            .rcpt-theme-compact { font-family: 'Courier New', monospace; font-size: 9.5px; line-height: 1.25; color: #24232B; }
            .rcpt-mini-header { display: flex; align-items: center; justify-content: space-between; gap: 4px; border-bottom: 1px dashed #666; padding-bottom: 4px; margin-bottom: 4px; }
            .rcpt-mini-brand { font-size: 11px; font-weight: 800; }
            .rcpt-mini-tagline { font-size: 7.5px; opacity: 0.75; }
            .rcpt-mini-badge { border: 1px solid #444; border-radius: 3px; padding: 1px 4px; font-size: 7.5px; font-weight: 700; }
            .rcpt-mini-meta { display: flex; justify-content: space-between; gap: 4px; border-bottom: 1px dashed #666; padding-bottom: 4px; margin-bottom: 4px; font-weight: 700; }
            .rcpt-mini-lines { display: flex; flex-direction: column; gap: 2px; border-bottom: 1px dashed #666; padding-bottom: 4px; margin-bottom: 4px; }
            .rcpt-mini-row { display: flex; justify-content: space-between; gap: 6px; }
            .rcpt-mini-item-summary { word-break: break-word; overflow-wrap: anywhere; }
            .rcpt-mini-amt { white-space: nowrap; font-variant-numeric: tabular-nums; }
            .rcpt-mini-total { display: flex; justify-content: space-between; align-items: center; font-size: 12px; font-weight: 800; padding-top: 2px; }
            .rcpt-mini-total-amt { font-variant-numeric: tabular-nums; }
            /* Theme 4: Modern Dark */
            .rcpt-theme-modern { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #24232B; }
            .rcpt-modern-hero { background: #18181E; color: #F8F7FA; text-align: center; padding: 8px 6px; border-radius: 4px 4px 0 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            .rcpt-modern-brand { font-size: 12.5px; font-weight: 800; letter-spacing: 0.6px; }
            .rcpt-modern-tagline { font-family: 'Courier New', monospace; font-size: 8px; color: #FFD5B6; letter-spacing: 0.6px; margin-top: 2px; }
            .rcpt-modern-pill { display: inline-block; margin-top: 4px; padding: 2px 7px; border-radius: 999px; background: #23232C; color: #F8F7FA; font-family: 'Courier New', monospace; font-size: 8px; font-weight: 700; }
            .rcpt-modern-body { padding: 7px 2px 2px; display: flex; flex-direction: column; gap: 6px; }
            .rcpt-modern-section { display: flex; flex-direction: column; gap: 2.5px; border-bottom: 1px dashed #b9b2af; padding-bottom: 5px; font-size: 9.5px; }
            .rcpt-modern-sums { display: flex; flex-direction: column; gap: 2.5px; font-size: 9.5px; }
            .rcpt-modern-kv { display: flex; justify-content: space-between; gap: 6px; }
            .rcpt-modern-mono { font-family: 'Courier New', monospace; font-weight: 700; white-space: nowrap; font-variant-numeric: tabular-nums; }
            .rcpt-modern-empty { font-size: 9px; color: #58423A; }
            .rcpt-modern-total-bar { background: #18181E; color: #F8F7FA; border-radius: 4px; padding: 5px 7px; display: flex; justify-content: space-between; align-items: center; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            .rcpt-modern-total-label { font-size: 9.5px; font-weight: 800; letter-spacing: 0.5px; }
            .rcpt-modern-total-amt { font-size: 13px; font-weight: 800; color: #FFAA65; font-variant-numeric: tabular-nums; }
            .rcpt-modern-footer { text-align: center; font-family: 'Courier New', monospace; font-size: 8px; color: #58423A; padding-top: 2px; }
          </style>
        </head>
        <body>
          <div id="thermal-printable-ticket">
            ${htmlContent}
          </div>
        </body>
      </html>
    `);
    doc.close();

    setTimeout(() => {
      try {
        printFrame.contentWindow?.focus();
        printFrame.contentWindow?.print();
      } catch {
        window.print();
      } finally {
        setTimeout(() => {
          if (document.body.contains(printFrame)) {
            document.body.removeChild(printFrame);
          }
        }, 1500);
      }
    }, 250);
  }

  /**
   * Test network printer reachability at given IP and port.
   * Performs an honest network probe without fake status.
   */
  public async testNetworkConnection(ip: string, port: number): Promise<{ success: boolean; error?: string }> {
    const trimmedIp = ip.trim();
    if (!trimmedIp) {
      this.networkConnected = false;
      return { success: false, error: 'Printer IP address cannot be empty.' };
    }

    const ipv4Pattern = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])$/;
    const isNumericAddress = /^[0-9.]+$/.test(trimmedIp);
    if (isNumericAddress) {
      if (!ipv4Pattern.test(trimmedIp)) {
        this.networkConnected = false;
        return { success: false, error: 'Invalid IPv4 address format (octets must be 0-255).' };
      }
    } else {
      const hostnamePattern = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
      if (!hostnamePattern.test(trimmedIp)) {
        this.networkConnected = false;
        return { success: false, error: 'Invalid hostname format.' };
      }
    }

    if (!port || port < 1 || port > 65535) {
      this.networkConnected = false;
      return { success: false, error: 'Port must be between 1 and 65535 (default 9100).' };
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.networkConnected = false;
      return { success: false, error: 'This device is currently offline. Connect to local Wi-Fi first.' };
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500);

      try {
        await fetch(`http://${trimmedIp}:${port}/`, {
          method: 'GET',
          mode: 'no-cors',
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        this.networkConnected = true;
        this.saveNetworkConfig(trimmedIp, port);
        return { success: true };
      } catch (fetchErr: any) {
        clearTimeout(timeoutId);
        if (fetchErr.name === 'AbortError') {
          this.networkConnected = false;
          return {
            success: false,
            error: `Connection timed out after 2.5s. Printer at ${trimmedIp}:${port} is not reachable.`,
          };
        }
        this.networkConnected = false;
        return {
          success: false,
          error: `Printer at ${trimmedIp}:${port} is not reachable (${fetchErr.message || 'Connection refused or blocked'}).`,
        };
      }
    } catch (err: any) {
      this.networkConnected = false;
      return {
        success: false,
        error: err?.message || 'Network test failed.',
      };
    }
  }

  /**
   * Formats a 58mm thermal receipt HTML for multi-setup or single sessions.
   */
  public formatGroupSessionTicket(data: GroupSessionTicketData): string {
    const timestamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
    const isRegular = data.mode === 'REGULAR';
    const durationStr = formatDuration(data.durationMinutes);

    return `
      <div class="center" style="margin-bottom: 3px;"><img src="/logo-256.png" width="34" height="34" alt="RD GAME ZONE" style="display: inline-block; border-radius: 6px; filter: grayscale(1) contrast(1.25);" /></div>
      <div class="center bold large">RD GAME ZONE</div>
      <div class="center bold" style="font-size: 9px; letter-spacing: 0.9px; margin-top: 2px;">NO GAMER NO ENTRY</div>
      <div class="center bold" style="margin-top: 3px;">SESSION RECEIPT</div>
      <div class="center" style="font-size: 10px; margin-bottom: 2px;">${timestamp}</div>
      <div class="divider"></div>
      ${data.tokenDisplay ? `<div class="center bold large" style="font-size: 15px; letter-spacing: 1px; border: 1px dashed #000; padding: 3px 0; margin: 4px 0;">${escapeHtml(data.tokenDisplay)}</div>` : ''}
      <div><strong>Customer:</strong> ${escapeHtml(data.customerName)}</div>
      ${data.customerPhone ? `<div><strong>Phone:</strong> ${escapeHtml(data.customerPhone)}</div>` : ''}
      <div><strong>Mode:</strong> ${escapeHtml(data.mode)}${isRegular ? ` (${durationStr})` : ' (Staff Closed)'}</div>
      <div><strong>Setups:</strong> ${data.setups.length} physical units</div>
      <div><strong>Total Players:</strong> ${data.totalPlayers} Players</div>
      <div class="divider"></div>
      <table class="table">
        <thead>
          <tr>
            <th>Setup</th>
            <th class="num">Players</th>
          </tr>
        </thead>
        <tbody>
          ${data.setups
            .map(
              (s) => `
            <tr>
              <td><strong>${escapeHtml(s.name)}</strong> ${s.platform ? `<span style="font-size: 8px; color: #555;">(${escapeHtml(s.platform)})</span>` : ''}</td>
              <td class="num">${s.players}P</td>
            </tr>
          `,
            )
            .join('')}
        </tbody>
      </table>
      <div class="divider"></div>
      ${
        isRegular
          ? `<div style="font-size: 9px; line-height: 1.3;">
              * Fixed duration session.<br/>
              * Overtime charged at 12 mins grace.<br/>
              * Hard store close at 11:30 PM.
            </div>`
          : `<div style="font-size: 9px; line-height: 1.3;">
              * OPEN TIMER: Continuous running.<br/>
              * Staff must manually end session.<br/>
              * Hard store close at 11:30 PM.
            </div>`
      }
      <div class="double-divider"></div>
      <div class="center bold" style="margin-top: 4px;">THANK YOU FOR GAMING!</div>
      <div class="center" style="font-size: 9px;">Please return controllers to desk</div>
    `;
  }

  /**
   * Prints group or single session ticket via 58mm thermal output.
   */
  public async printGroupSessionTicket(data: GroupSessionTicketData): Promise<void> {
    await this.printTicket(`RD GAME ZONE - ${data.customerName}`, this.formatGroupSessionTicket(data), groupSessionLines(data));
  }

  /**
   * Format the 58mm thermal Advance Booking Bill matching Spec 20 & 37
   */
  public formatAdvanceBookingBillHtml(data: AdvanceBookingBillData): string {
    return `
      <div class="center" style="margin-bottom: 6px;">
        <img src="/logo-256.png" width="36" height="36" alt="RD GAME ZONE" style="display: inline-block; margin-bottom: 4px; border-radius: 6px; filter: grayscale(1) contrast(1.25);" />
        <div class="bold large">RD GAME ZONE</div>
        <div class="bold" style="font-size: 9px; letter-spacing: 0.9px; margin-top: 2px;">NO GAMER NO ENTRY</div>
        <div style="font-size: 10.5px; letter-spacing: 0.8px; font-weight: 700; margin-top: 3px;">ADVANCE BOOKING</div>
      </div>
      <div class="divider"></div>
      ${data.tokenDisplay ? `<div class="center bold large" style="font-size: 15px; letter-spacing: 1px; border: 1px dashed #000; padding: 3px 0; margin: 4px 0;">${escapeHtml(data.tokenDisplay)}</div>` : ''}

      <div style="margin: 4px 0;"><strong>Booking ID:</strong> #${escapeHtml(data.bookingId)}</div>
      <div style="margin: 5px 0;">
        <div style="font-size: 9px; color: #333; font-weight: bold;">Customer:</div>
        <div class="bold" style="font-size: 12px;">${escapeHtml(data.customerName)}</div>
      </div>
      ${data.customerPhone ? `
      <div style="margin: 5px 0;">
        <div style="font-size: 9px; color: #333; font-weight: bold;">Phone:</div>
        <div>${escapeHtml(data.customerPhone)}</div>
      </div>` : ''}

      <div style="margin: 5px 0;">
        <div style="font-size: 9px; color: #333; font-weight: bold;">Date:</div>
        <div>${escapeHtml(data.dateFormatted)}</div>
      </div>

      <div class="row" style="margin: 5px 0;">
        <div><span style="font-size: 9px; font-weight: bold;">Start:</span> ${escapeHtml(data.startTimeFormatted)}</div>
        <div><span style="font-size: 9px; font-weight: bold;">End:</span> ${escapeHtml(data.endTimeFormatted)}</div>
      </div>

      <div class="divider"></div>
      <div class="bold" style="margin: 4px 0 2px 0; font-size: 10px; letter-spacing: 1px;">SETUPS</div>
      <table class="table" style="margin: 2px 0;">
        ${data.setups.map(s => `
          <tr>
            <td style="font-weight: bold;">${escapeHtml(s.name)}</td>
            <td class="num bold">${s.players}P</td>
          </tr>
        `).join('')}
      </table>

      <div class="divider"></div>
      <div class="row bold" style="margin: 4px 0;">
        <span>Players: ${data.totalPlayers}</span>
        <span>Setups: ${data.totalSetups}</span>
      </div>

      ${Array.isArray(data.foodItems) && data.foodItems.length > 0 ? `
      <div class="divider"></div>
      <div class="bold" style="margin: 4px 0 2px 0; font-size: 10px; letter-spacing: 1px;">FOOD ORDER</div>
      <table class="table" style="margin: 2px 0;">
        ${data.foodItems.filter((item) => item && item.quantity > 0).map((item) => `
          <tr>
            <td>${escapeHtml(item.name)}</td>
            <td class="num bold">${item.quantity}</td>
          </tr>
        `).join('')}
      </table>` : ''}

      ${(data.paymentStatus !== undefined || data.paidAmountInr !== undefined) ? `
      <div class="divider"></div>
      <div class="row" style="margin: 3px 0;">
        <span>Payment Status:</span>
        <span class="bold">${escapeHtml(formatBookingPaymentStatusLabel(data.paymentStatus))}</span>
      </div>
      <div class="row" style="margin: 3px 0;">
        <span>Amount Received:</span>
        <span class="bold">${escapeHtml(formatBookingAmountDisplay(data.paidAmountInr))}</span>
      </div>` : ''}

      <div style="margin: 6px 0; text-align: center;">
        <div style="font-size: 9px; color: #333; font-weight: bold;">STATUS</div>
        <div class="bold large" style="letter-spacing: 1px;">${escapeHtml(data.status || 'CONFIRMED')}</div>
      </div>

      <div class="divider"></div>
      <div class="center bold" style="margin-top: 6px;">THANK YOU</div>
      <div class="center bold">RD GAME ZONE</div>
    `;
  }

  /**
   * Prints the 58mm thermal Advance Booking Bill directly
   */
  public async printAdvanceBookingBill(data: AdvanceBookingBillData): Promise<void> {
    await this.printTicket(`RD GAME ZONE - Booking #${data.bookingId}`, this.formatAdvanceBookingBillHtml(data), advanceBookingLines(data));
  }

  /**
   * Prints a 58mm POS billing receipt (or historical reprint) via existing direct/browser transports.
   */
  public async printPosBillTicket(
    title: string,
    html: string,
    lines: PrinterTicketLine[],
  ): Promise<boolean> {
    return this.printTicket(title, html, lines);
  }

  /**
   * Quick utility to print a 58mm booking confirmation ticket
   */
  public async printBookingTicket(booking: any): Promise<void> {
    const list = Array.isArray(booking) ? booking : [booking];
    if (list.length === 0) return;
    const b = selectCanonicalGroupBookingLead(list) ?? list[0];
    const foodItems = normalizeBookingFoodSelections(b?.foodItems ?? b?.food_items);
    const paymentStatus = b?.paymentStatus ?? b?.payment_status;
    const paidAmountInr = b?.paidAmountInr ?? b?.paid_amount_inr ?? null;
    const html = `
      <div class="center" style="margin-bottom: 3px;"><img src="/logo-256.png" width="34" height="34" alt="RD GAME ZONE" style="display: inline-block; border-radius: 6px; filter: grayscale(1) contrast(1.25);" /></div>
      <div class="center bold large">RD GAME ZONE</div>
      <div class="center bold" style="font-size: 9px; letter-spacing: 0.9px; margin-top: 2px;">NO GAMER NO ENTRY</div>
      <div class="center bold" style="margin-top: 3px;">BOOKING CONFIRMATION</div>
      <div class="divider"></div>
      ${b.tokenDisplay ? `<div class="center bold large" style="font-size: 15px; letter-spacing: 1px; border: 1px dashed #000; padding: 3px 0; margin: 4px 0;">${escapeHtml(b.tokenDisplay)}</div>` : ''}
      <div><strong>Customer:</strong> ${escapeHtml(b.customerName || 'Customer')}</div>
      ${b.customerPhone ? `<div><strong>Phone:</strong> ${escapeHtml(b.customerPhone)}</div>` : ''}
      <div><strong>Date:</strong> ${escapeHtml(b.scheduledDate || '')}</div>
      <div class="divider"></div>
      <table class="table">
        <tr><th>Setup</th><th>Time</th><th class="num">P</th></tr>
        ${list.map((item: any) => `
          <tr>
            <td>${escapeHtml(item.stationName || item.stationId)}</td>
            <td>${formatBookingTime(item.scheduledStartTime)}</td>
            <td class="num">${item.playerCount}P</td>
          </tr>
        `).join('')}
      </table>
      ${foodItems.length > 0 ? `
      <div class="divider"></div>
      <div class="bold" style="margin: 3px 0 2px 0; font-size: 10px; letter-spacing: 0.5px;">FOOD ORDER</div>
      <table class="table">
        <tr><th>Food item</th><th class="num">Qty</th></tr>
        ${foodItems.map((item) => `
          <tr>
            <td>${escapeHtml(item.name)}</td>
            <td class="num bold">${item.quantity}</td>
          </tr>
        `).join('')}
      </table>` : ''}
      <div class="divider"></div>
      <div class="row" style="margin: 3px 0;">
        <span><strong>Payment Status:</strong></span>
        <span class="bold">${escapeHtml(formatBookingPaymentStatusLabel(paymentStatus))}</span>
      </div>
      <div class="row" style="margin: 3px 0;">
        <span><strong>Amount Received:</strong></span>
        <span class="bold">${escapeHtml(formatBookingAmountDisplay(paidAmountInr))}</span>
      </div>
      <div class="divider"></div>
      <div class="center" style="font-size: 9px; margin-top: 4px;">Please arrive 5 mins before start time</div>
      <div class="center bold" style="margin-top: 6px;">THANK YOU!</div>
    `;
    await this.printTicket('RD GAME ZONE - Booking Confirmation', html, bookingLines(list));
  }
}

export const printerService = new PrinterService();