const { io } = require('socket.io-client');

console.log('Connecting to Socket.IO at http://localhost:3001...');
const socket = io('http://localhost:3001', {
  transports: ['websocket'],
});

socket.on('connect', () => {
  console.log('Socket.IO connected successfully! Socket ID:', socket.id);
  const startTime = Date.now();
  console.log('Emitting client:ping...');
  socket.emit('client:ping', { clientTime: startTime });
});

socket.on('server:pong', (payload) => {
  const roundTrip = Date.now() - payload.clientTime;
  console.log('Received server:pong!');
  console.log('Roundtrip Latency:', roundTrip, 'ms');
  console.log('Payload:', payload);
  socket.disconnect();
  console.log('Socket.IO verification passed successfully!');
  process.exit(0);
});

socket.on('connect_error', (err) => {
  console.error('Socket connection error:', err);
  process.exit(1);
});

setTimeout(() => {
  console.error('Socket test timed out after 5s');
  process.exit(1);
}, 5000);
