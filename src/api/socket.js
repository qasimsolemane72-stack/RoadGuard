import { io } from 'socket.io-client';

// Connects to the current host; Vite dev proxy forwards /socket.io to the backend API.
export const socket = io({
  autoConnect: true,
  transports: ['polling', 'websocket'],
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
});
