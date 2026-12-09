/**
 * Printer Service — RD Dashboard
 * Supports KP206B-UB 58mm ESC/POS Thermal Printer (Bluetooth / USB)
 * & Universal 58mm System Print Fallback.
 *
 * Line width: 32 characters (58mm paper).
 */

export type PrinterConnectionType = 'BROWSER' | 'BLUETOOTH' | 'NETWORK' | 'USB';

export interface NetworkPrinterConfig {
  ip: string;
  port: number;
}

export interface PrinterTicketLine {
  text: string;
  align?: 'left' | 'center' | 'right';
  bold?: boolean;
  doubleHeight?: boolean;
}

export interface PrinterDeviceState {
  isSupported: boolean;
  isConnected: boolean;
  deviceName?: string;
  error?: string;
  connectionType: PrinterConnectionType;
  networkConfig: NetworkPrinterConfig;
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
}

const STORAGE_KEY_CONN_TYPE = 'rd_printer_connection_type';
const STORAGE_KEY_NET_IP = 'rd_printer_network_ip';
const STORAGE_KEY_NET_PORT = 'rd_printer_network_port';

function escapeHtml(str: unknown): string {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

class PrinterService {
  private bluetoothDevice: any = null;
  private characteristic: any = null;
  private isConnected = false;
  private deviceName = 'KP206B-UB';
  private networkConnected = false;

  public isBluetoothSupported(): boolean {
    return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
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
    let isConnected = false;
    let deviceName: string | undefined;

    if (connType === 'BLUETOOTH') {
      isConnected = this.isConnected;
      deviceName = this.isConnected ? this.deviceName : undefined;
    } else if (connType === 'NETWORK') {
      isConnected = this.networkConnected;
      const net = this.getNetworkConfig();
      deviceName = `Network (${net.ip}:${net.port})`;
    } else if (connType === 'USB') {
      isConnected = false;
      deviceName = 'USB ESC/POS';
    } else {
      // Browser universal print is always available
      isConnected = true;
      deviceName = 'Universal 58mm System Print';
    }

    return {
      isSupported: connType === 'BLUETOOTH' ? this.isBluetoothSupported() : true,
      isConnected,
      deviceName,
      connectionType: connType,
      networkConfig: this.getNetworkConfig(),
    };
  }

  /**
   * Connect to KP206B-UB via Web Bluetooth API (Chrome on Android/Desktop)
   */
  public async connectBluetooth(): Promise<{ success: boolean; error?: string }> {
    if (!this.isBluetoothSupported()) {
      return {
        success: false,
        error: 'Printer connection unavailable on this browser/device.',
      };
    }

    try {
      const nav = navigator as any;
      const device = await nav.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: [
          '000018f0-0000-1000-8000-00805f9b34fb', // Standard Printer Service
          'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
          '49535343-fe7d-4ae5-8fa9-9fafd205e455', // ISSC transparent
        ],
      });

      const server = await device.gatt?.connect();
      if (!server) {
        throw new Error('Could not establish GATT connection to printer.');
      }

      this.bluetoothDevice = device;
      this.deviceName = device.name || 'KP206B-UB';
      this.isConnected = true;

      // Handle disconnect event
      device.addEventListener('gattserverdisconnected', () => {
        this.isConnected = false;
        this.characteristic = null;
      });

      return { success: true };
    } catch (err: any) {
      this.isConnected = false;
      return {
        success: false,
        error: err?.message || 'Bluetooth connection was cancelled or failed.',
      };
    }
  }

  public disconnectBluetooth(): void {
    if (this.bluetoothDevice?.gatt?.connected) {
      this.bluetoothDevice.gatt.disconnect();
    }
    this.isConnected = false;
    this.characteristic = null;
  }

  /**
   * Generates standard ESC/POS binary bytes for a 58mm thermal ticket.
   */
  public generateEscPos(lines: PrinterTicketLine[]): Uint8Array {
    const bytes: number[] = [];

    // ESC @: Initialize printer
    bytes.push(0x1b, 0x40);

    for (const line of lines) {
      // Alignment
      if (line.align === 'center') {
        bytes.push(0x1b, 0x61, 0x01);
      } else if (line.align === 'right') {
        bytes.push(0x1b, 0x61, 0x02);
      } else {
        bytes.push(0x1b, 0x61, 0x00);
      }

      // Bold
      bytes.push(0x1b, 0x45, line.bold ? 0x01 : 0x00);

      // Text size
      if (line.doubleHeight) {
        bytes.push(0x1d, 0x21, 0x01); // Double height
      } else {
        bytes.push(0x1d, 0x21, 0x00); // Normal
      }

      // Text characters
      const encoded = new TextEncoder().encode(line.text);
      for (const b of encoded) {
        bytes.push(b);
      }
      bytes.push(0x0a); // Line feed
    }

    // Extra line feeds & Cut command (GS V 66 0)
    bytes.push(0x0a, 0x0a, 0x0a);
    bytes.push(0x1d, 0x56, 0x42, 0x00);

    return new Uint8Array(bytes);
  }

  /**
   * Prints ticket via Bluetooth if connected, otherwise returns false.
   */
  public async printEscPos(lines: PrinterTicketLine[]): Promise<boolean> {
    if (!this.isConnected || !this.characteristic) {
      return false;
    }
    try {
      const data = this.generateEscPos(lines);
      // Send in 20-byte chunks if needed for BLE MTU
      const chunkSize = 100;
      for (let i = 0; i < data.length; i += chunkSize) {
        const chunk = data.slice(i, i + chunkSize);
        await this.characteristic.writeValue(chunk);
      }
      return true;
    } catch {
      return false;
    }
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
              line-height: 1.25;
            }
            .center { text-align: center; }
            .right { text-align: right; }
            .bold { font-weight: bold; }
            .large { font-size: 13px; font-weight: bold; }
            .divider { border-bottom: 1px dashed #000; margin: 4px 0; }
            .double-divider { border-bottom: 2px solid #000; margin: 4px 0; }
            .table { width: 100%; border-collapse: collapse; margin: 4px 0; }
            .table th, .table td { text-align: left; padding: 2px 0; font-size: 10px; }
            .table td.num { text-align: right; }
            .tag-status { border: 1px solid #000; padding: 1px 3px; font-size: 8px; font-weight: bold; }
            .row { display: flex; justify-content: space-between; margin: 2px 0; }
            .subtext { font-size: 9.5px; color: #333; }
            .time-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 2px; font-size: 10px; margin: 2px 0; }
            .rem-line { margin-top: 3px; font-size: 10px; }
            .empty-notice { padding: 14px 0; font-weight: bold; text-align: center; }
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
    const durationStr = data.durationMinutes
      ? data.durationMinutes >= 60
        ? `${data.durationMinutes / 60}h`
        : `${data.durationMinutes}m`
      : 'Open';

    return `
      <div class="center bold large">RD GAME ZONE</div>
      <div class="center bold">SESSION RECEIPT</div>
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
  public printGroupSessionTicket(data: GroupSessionTicketData): void {
    const html = this.formatGroupSessionTicket(data);
    this.printHtml58mm(`RD GAME ZONE - ${data.customerName}`, html);
  }

  /**
   * Format the 58mm thermal Advance Booking Bill matching Spec 20 & 37
   */
  public formatAdvanceBookingBillHtml(data: AdvanceBookingBillData): string {
    return `
      <div class="center" style="margin-bottom: 6px;">
        <img src="/icon.svg" width="36" height="36" alt="RD GAME ZONE" style="display: inline-block; margin-bottom: 4px; border-radius: 4px;" />
        <div class="bold large">RD GAME ZONE</div>
        <div style="font-size: 11px; letter-spacing: 1px; font-weight: 600;">ADVANCE BOOKING</div>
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
  public printAdvanceBookingBill(data: AdvanceBookingBillData): void {
    const html = this.formatAdvanceBookingBillHtml(data);
    this.printHtml58mm(`RD GAME ZONE - Booking #${data.bookingId}`, html);
  }

  /**
   * Quick utility to print a 58mm booking confirmation ticket
   */
  public printBookingTicket(booking: any): void {
    const list = Array.isArray(booking) ? booking : [booking];
    if (list.length === 0) return;
    const b = list[0];
    const html = `
      <div class="center bold large">RD GAME ZONE</div>
      <div class="center">BOOKING CONFIRMATION</div>
      <div class="divider"></div>
      ${b.tokenDisplay ? `<div class="center bold large" style="font-size: 15px; letter-spacing: 1px; border: 1px dashed #000; padding: 3px 0; margin: 4px 0;">${escapeHtml(b.tokenDisplay)}</div>` : ''}
      <div><strong>Customer:</strong> ${escapeHtml(b.customerName || 'Customer')}</div>
      <div><strong>Date:</strong> ${escapeHtml(b.scheduledDate || '')}</div>
      <div class="divider"></div>
      <table class="table">
        <tr><th>Setup</th><th>Time</th><th class="num">P</th></tr>
        ${list.map((item: any) => `
          <tr>
            <td>${escapeHtml(item.stationName || item.stationId)}</td>
            <td>${new Date(item.scheduledStartTime).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}</td>
            <td class="num">${item.playerCount}P</td>
          </tr>
        `).join('')}
      </table>
      <div class="divider"></div>
      <div class="center" style="font-size: 9px; margin-top: 4px;">Please arrive 5 mins before start time</div>
      <div class="center bold" style="margin-top: 6px;">THANK YOU!</div>
    `;
    this.printHtml58mm('RD GAME ZONE - Booking Confirmation', html);
  }
}

export const printerService = new PrinterService();
