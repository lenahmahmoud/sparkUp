import { Algorithm, hash, verify } from '@node-rs/argon2';

const DUMMY_PASSWORD = 'sparkup-dummy-password-1';

let dummyHashPromise;

export async function hashPassword(plain) {
  return hash(plain, { algorithm: Algorithm.Argon2id });
}

export async function verifyPassword(storedHash, plain) {
  if (typeof storedHash !== 'string' || storedHash.length === 0) return false;

  try {
    return await verify(storedHash, plain);
  } catch {
    return false;
  }
}

export async function fakeVerify(plain) {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword(DUMMY_PASSWORD);
  }

  try {
    await verifyPassword(await dummyHashPromise, plain);
  } catch {
    // The result is intentionally ignored; this only burns verification time.
  }

  return false;
}
