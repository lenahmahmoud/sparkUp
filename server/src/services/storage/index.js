import { read, remove, save } from './localDisk.js';

// The active storage implementation. Controllers depend only on this object, so
// a future cloud adapter can replace localDisk without touching controllers.
export const storage = Object.freeze({ save, read, remove });

export { read, remove, save };

export default storage;
