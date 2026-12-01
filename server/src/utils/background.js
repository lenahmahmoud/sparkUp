const pending = new Set();

export function runInBackground(promise) {
  const safe = Promise.resolve(promise)
    .catch((error) => {
      console.error(
        `[background] ${error?.name ?? 'Error'}: ${error?.message ?? 'unknown error'}`
      );
    })
    .finally(() => {
      pending.delete(safe);
    });

  pending.add(safe);

  return safe;
}

export async function flushBackground() {
  await Promise.allSettled([...pending]);
}
