import { io } from 'socket.io-client';

const SOCKET_URL = (import.meta.env.VITE_SOCKET_URL || import.meta.env.VITE_BACKEND_URL || '').replace(/\/$/, '') || undefined;

// Connects to VITE_SOCKET_URL / VITE_BACKEND_URL in split deployments, or current host in dev/Nginx proxy.
export const socket = io(SOCKET_URL, {
  autoConnect: true,
  transports: ['polling', 'websocket'],
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
});
