const realNow = () => new Date();

let currentNow = realNow;

export function now() {
  return currentNow();
}

export function setNow(fn) {
  if (fn === null || fn === undefined) {
    currentNow = realNow;
    return;
  }

  if (typeof fn !== 'function') {
    throw new TypeError('setNow expects a function, null, or undefined');
  }

  currentNow = fn;
}
