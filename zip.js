"use strict";
// ZIP with stored entries: the photographs and contact sheets are compressed already.
const crcTable = Array.from({length: 256}, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});
async function crc32(blob) {
  const reader = blob.stream().getReader();
  let crc = 0xffffffff;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    for (const byte of value) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function header(size) {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  return {bytes, u16: (offset, n) => view.setUint16(offset, n, true), u32: (offset, n) => view.setUint32(offset, n, true)};
}
class ZipWriter {
  constructor() {
    this.parts = [];
    this.directory = [];
    this.offset = 0;
    this.count = 0;
  }
  async add(path, data) {
    const name = new TextEncoder().encode(path);
    const blob = data instanceof Blob ? data : new Blob([data]);
    const length = blob.size;
    if (this.count >= 65534 || this.offset + length + name.length + 30 >= 0xffffffff) throw new Error("单批 ZIP 超出容量，请分批导出");
    const crc = await crc32(blob);
    const now = new Date();
    const day = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >>> 1);
    const local = header(30);
    local.u32(0, 0x04034b50); local.u16(4, 20); local.u16(6, 0x0800);
    local.u16(10, time); local.u16(12, day); local.u32(14, crc);
    local.u32(18, length); local.u32(22, length); local.u16(26, name.length);
    this.parts.push(local.bytes, name, blob);
    const dir = header(46);
    dir.u32(0, 0x02014b50); dir.u16(4, 20); dir.u16(6, 20); dir.u16(8, 0x0800);
    dir.u16(12, time); dir.u16(14, day); dir.u32(16, crc); dir.u32(20, length);
    dir.u32(24, length); dir.u16(28, name.length); dir.u32(42, this.offset);
    this.directory.push(dir.bytes, name);
    this.offset += 30 + name.length + length;
    this.count++;
  }
  finish() {
    const length = this.directory.reduce((n, p) => n + p.length, 0);
    if (this.offset + length >= 0xffffffff) throw new Error("单批 ZIP 超出容量，请分批导出");
    const end = header(22);
    end.u32(0, 0x06054b50); end.u16(8, this.count); end.u16(10, this.count);
    end.u32(12, length); end.u32(16, this.offset);
    return new Blob([...this.parts, ...this.directory, end.bytes], {type: "application/zip"});
  }
}
