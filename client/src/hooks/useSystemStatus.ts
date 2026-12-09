import { useEffect, useState, useCallback } from 'react';
import { fetchHealthCheck, HealthCheckResult } from '../services/api.ts';
import { getSocket } from '../services/socket.ts';
import { SOCKET_EVENTS, PongPayload, SystemStatusPayload } from '@rd-dashboard/shared';

export interface SystemStatusState {
  health: HealthCheckResult | null;
  isOnline: boolean;
  isLoading: boolean;
  socketConnected: boolean;
  socketId: string;
  pingLatency: number | null;
  connectedClients: number;
  refreshHealth: () => Promise<void>;
  testPing: () => void;
}

export function useSystemStatus(): SystemStatusState {
  const [health, setHealth] = useState<HealthCheckResult | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [socketConnected, setSocketConnected] = useState<boolean>(false);
  const [socketId, setSocketId] = useState<string>('');
  const [pingLatency, setPingLatency] = useState<number | null>(null);
  const [connectedClients, setConnectedClients] = useState<number>(0);

  const refreshHealth = useCallback(async () => {
    setIsLoading(true);
    const result = await fetchHealthCheck();
    setHealth(result);
    setIsLoading(false);
  }, []);

  const testPing = useCallback(() => {
    const socket = getSocket();
    if (!socket.connected) return;
    socket.emit(SOCKET_EVENTS.CLIENT_PING, { clientTime: Date.now() });
  }, []);

  useEffect(() => {
    const socket = getSocket();

    const onConnect = () => {
      setSocketConnected(true);
      setSocketId(socket.id || '');
    };

    const onDisconnect = () => {
      setSocketConnected(false);
      setSocketId('');
    };

    const onPong = (payload: PongPayload) => {
      const roundTrip = Math.max(1, Date.now() - payload.clientTime);
      setPingLatency(roundTrip);
    };

    const onSystemStatus = (payload: SystemStatusPayload) => {
      setConnectedClients(Math.max(0, Number(payload?.connectedClients || 0)));
    };

    socket.on(SOCKET_EVENTS.CONNECT, onConnect);
    socket.on(SOCKET_EVENTS.DISCONNECT, onDisconnect);
    socket.on(SOCKET_EVENTS.SERVER_PONG, onPong);
    socket.on(SOCKET_EVENTS.SYSTEM_STATUS, onSystemStatus);

    if (socket.connected) {
      onConnect();
    }

    refreshHealth();
    const interval = setInterval(refreshHealth, 12000);

    return () => {
      socket.off(SOCKET_EVENTS.CONNECT, onConnect);
      socket.off(SOCKET_EVENTS.DISCONNECT, onDisconnect);
      socket.off(SOCKET_EVENTS.SERVER_PONG, onPong);
      socket.off(SOCKET_EVENTS.SYSTEM_STATUS, onSystemStatus);
      clearInterval(interval);
    };
  }, [refreshHealth]);

  const isOnline = health?.data?.status === 'ok';

  return {
    health,
    isOnline,
    isLoading,
    socketConnected,
    socketId,
    pingLatency,
    connectedClients: health?.data?.realtime?.connectedClients ?? connectedClients,
    refreshHealth,
    testPing,
  };
}
