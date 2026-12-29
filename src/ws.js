// Minimal RFC 6455 WebSocket server — zero dependencies, so `npm start`
// works anywhere with no install step. Handles text frames (incl.
// fragmented + masked client frames), ping/pong, and close. That is all
// Twilio ConversationRelay needs: UTF-8 JSON text frames both ways.
import crypto from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export function isUpgrade(req) {
  return (req.headers.upgrade || '').toLowerCase() === 'websocket' &&
         Boolean(req.headers['sec-websocket-key']);
}

export function acceptUpgrade(req, socket, onConnection) {
  const accept = crypto.createHash('sha1')
    .update(req.headers['sec-websocket-key'] + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);

  const conn = new Connection(socket);
  onConnection(conn);
  return conn;
}

class Connection {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.handlers = { message: [], close: [] };
    this.open = true;
    socket.on('data', (chunk) => this.#onData(chunk));
    socket.on('close', () => this.#emitClose());
    socket.on('error', () => this.#emitClose());
  }
  on(event, fn) { this.handlers[event]?.push(fn); }
  #emitClose() {
    if (!this.open) return;
    this.open = false;
    for (const fn of this.handlers.close) fn();
  }
  send(text) {
    if (!this.open) return;
    this.socket.write(frame(0x1, Buffer.from(String(text), 'utf8')));
  }
  close() {
    if (!this.open) return;
    try { this.socket.write(frame(0x8, Buffer.alloc(0))); } catch {}
    this.socket.end();
    this.#emitClose();
  }
  #onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const parsed = parseFrame(this.buffer);
      if (!parsed) return;
      this.buffer = this.buffer.subarray(parsed.consumed);
      const { fin, opcode, payload } = parsed;
      if (opcode === 0x8) { this.close(); return; }            // close
      if (opcode === 0x9) { this.socket.write(frame(0xA, payload)); continue; } // ping->pong
      if (opcode === 0xA) continue;                              // pong
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {  // text/binary/continuation
        this.fragments.push(payload);
        if (fin) {
          const msg = Buffer.concat(this.fragments).toString('utf8');
          this.fragments = [];
          for (const fn of this.handlers.message) fn(msg);
        }
      }
    }
  }
}

function frame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]); // server frames are unmasked
}

function parseFrame(buf) {
  if (buf.length < 2) return null;
  const fin = (buf[0] & 0x80) !== 0;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < offset + 2) return null;
    len = buf.readUInt16BE(offset); offset += 2;
  } else if (len === 127) {
    if (buf.length < offset + 8) return null;
    len = Number(buf.readBigUInt64BE(offset)); offset += 8;
  }
  let mask = null;
  if (masked) {
    if (buf.length < offset + 4) return null;
    mask = buf.subarray(offset, offset + 4); offset += 4;
  }
  if (buf.length < offset + len) return null;
  let payload = Buffer.from(buf.subarray(offset, offset + len));
  if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
  return { fin, opcode, payload, consumed: offset + len };
}
