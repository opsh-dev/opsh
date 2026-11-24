import { describe, expect, it } from 'vitest';
import { reconnectDelay } from '../../../src/ssh/manager.js';

describe('reconnect backoff', () => {
  it('grows exponentially and clamps', () => {
    expect(reconnectDelay(1, 1000, 30000)).toBe(1000);
    expect(reconnectDelay(2, 1000, 30000)).toBe(2000);
    expect(reconnectDelay(3, 1000, 30000)).toBe(4000);
    expect(reconnectDelay(10, 1000, 30000)).toBe(30000);
  });

  it('handles invalid attempt numbers safely', () => {
    expect(reconnectDelay(0, 1000, 30000)).toBe(1000);
    expect(reconnectDelay(-5, 1000, 30000)).toBe(1000);
  });
});
