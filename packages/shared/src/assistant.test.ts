import { describe, expect, it } from 'vitest';
import { accessAllows } from './assistant';
import { SERVER_ROUTE_PATTERN } from './server-routes';

describe('assistant access', () => {
  it('caps permissions in order', () => {
    expect(accessAllows('off', 'read')).toBe(false);
    expect(accessAllows('read', 'read')).toBe(true);
    expect(accessAllows('read', 'plans')).toBe(false);
    expect(accessAllows('plans', 'bookings')).toBe(false);
    expect(accessAllows('bookings', 'plans')).toBe(true);
  });

  // The installed app must let the assistant addresses through and still own its own screens.
  it('keeps server addresses and app screens apart', () => {
    for (const path of ['/mcp', '/oauth/authorize', '/.well-known/oauth-protected-resource']) {
      expect(path).toMatch(SERVER_ROUTE_PATTERN);
    }
    for (const path of ['/assistant/approve/x', '/settings/assistants', '/xwell-known/a']) {
      expect(path).not.toMatch(SERVER_ROUTE_PATTERN);
    }
  });
});
