// Simple in-memory failure limiter (per server instance; resets on restart).
const failures = new Map(); // key -> [timestamps]

function recent(key, windowMs) {
    const now = Date.now();
    const list = (failures.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length) failures.set(key, list);
    else failures.delete(key);
    return list;
}

export function isRateLimited(key, max = 5, windowMs = 15 * 60 * 1000) {
    return recent(key, windowMs).length >= max;
}

export function recordFailure(key, windowMs = 15 * 60 * 1000) {
    const list = recent(key, windowMs);
    list.push(Date.now());
    failures.set(key, list);
}

export function clearFailures(key) {
    failures.delete(key);
}
