const MAX_CONCURRENT = 2;

let active = 0;
const waiting = [];

async function acquire() {
  if (active < MAX_CONCURRENT) {
    active += 1;
    return;
  }

  await new Promise((resolve) => waiting.push(resolve));
  active += 1;
}

function release() {
  active -= 1;

  const next = waiting.shift();
  if (next) next();
}

/** Run a CPU-bound PDF parse while limiting concurrency to two operations. */
export async function withPdfSlot(fn) {
  await acquire();

  try {
    return await fn();
  } finally {
    release();
  }
}
