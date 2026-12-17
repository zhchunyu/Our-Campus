// Hook harness for notification tests. Effects run after each explicit render.
let index = 0
let slots = []
const effects = []
export function useRef(current) {
  return slots[index++] ??= { current }
}
export function useState(value) {
  const slot = slots[index++] ??= { value: typeof value === 'function' ? value() : value }
  return [slot.value, next => { slot.value = typeof next === 'function' ? next(slot.value) : next }]
}
export function useCallback(fn, deps) {
  const i = index++
  const old = slots[i]
  if (!old || deps.some((v, j) => old.deps[j] !== v)) slots[i] = { fn, deps }
  return slots[i].fn
}
export function useEffect(fn, deps) {
  const i = index++
  const old = slots[i]
  if (!old || deps.some((v, j) => old.deps[j] !== v)) effects.push(() => {
    old?.cleanup?.()
    slots[i] = { cleanup: fn(), deps }
  })
}
export function renderHook(fn, ...args) {
  index = 0
  const result = fn(...args)
  effects.splice(0).forEach(effect => effect())
  return result
}
export function cleanup() {
  slots.forEach(slot => slot.cleanup?.())
  slots = []
  effects.length = 0
}
export function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
