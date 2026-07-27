import { describe, it, expect } from 'vitest';
import { NodeBehaviorRegistry } from './registry.js';

describe('NodeBehaviorRegistry', () => {
  it('contains the Google Calendar node behavior as impure and mockable', () => {
    const registry = new NodeBehaviorRegistry();
    const behavior = registry.get('n8n-nodes-base.googleCalendar');

    expect(behavior).toBeDefined();
    expect(behavior?.type).toBe('n8n-nodes-base.googleCalendar');
    expect(behavior?.purity).toBe('impure');
    expect(behavior?.mockable).toBe(true);
  });
});
