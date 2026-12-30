const fs = require('node:fs');

const CHUNK_BYTES = 8 * 1024 * 1024;

// Yields the first `size` bytes line by line, so a transcript is never held in one string or buffer (Node caps both).
function* readLines(fd, size, chunkBytes = CHUNK_BYTES) {
  let position = 0;
  let start = 0;
  let partial = [];
  while (position < size) {
    const chunk = Buffer.allocUnsafe(Math.min(chunkBytes, size - position));
    const read = fs.readSync(fd, chunk, 0, chunk.length, position);
    if (read === 0) break;
    const block = chunk.subarray(0, read);
    let from = 0;
    let newline = block.indexOf(0x0a);
    while (newline !== -1) {
      partial.push(block.subarray(from, newline));
      const bytes = partial.length === 1 ? partial[0] : Buffer.concat(partial);
      yield { bytes, start, complete: true };
      partial = [];
      from = newline + 1;
      start = position + from;
      newline = block.indexOf(0x0a, from);
    }
    if (from < read) partial.push(block.subarray(from));
    position += read;
  }
  if (partial.length > 0) {
    yield { bytes: Buffer.concat(partial), start, complete: false };
  }
}

module.exports = { readLines };
