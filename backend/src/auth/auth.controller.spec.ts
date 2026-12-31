import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

function fakeRes() {
  return { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };
}

describe('AuthController.googleCallback', () => {
  it('redirects home (not a 401) when Google reports error=access_denied', async () => {
    const controller = new AuthController({} as AuthService);
    const res = fakeRes();

    await controller.googleCallback(
      undefined as unknown as string,
      'some-state',
      'access_denied',
      { headers: {} },
      res,
    );

    expect(res.redirect).toHaveBeenCalledWith(expect.stringMatching(/^https?:\/\//));
    expect(res.clearCookie).toHaveBeenCalledWith('wp_oauth', { path: '/auth' });
  });

  it('redirects home instead of throwing on state mismatch', async () => {
    const controller = new AuthController({} as AuthService);
    const res = fakeRes();
    const req = {
      headers: {
        cookie:
          'wp_oauth=' +
          encodeURIComponent(JSON.stringify({ state: 'expected', codeVerifier: 'v' })),
      },
    };

    await controller.googleCallback(
      'some-code',
      'wrong-state',
      undefined as unknown as string,
      req,
      res,
    );

    expect(res.redirect).toHaveBeenCalled();
  });

  // An installed PWA captures the callback navigation, so the browser and the app window
  // both redeem one single-use code and the loser gets `invalid_grant` from Google. The
  // winner has already set the refresh cookie in the jar they share, so the loser must land
  // home signed in rather than render a 500 over a login that worked.
  it('redirects home when the code is refused (a second redemption of one code)', async () => {
    const auth = {
      handleGoogleCallback: vi
        .fn()
        .mockRejectedValue(
          new Error('Google token exchange failed: 400 {"error":"invalid_grant"}'),
        ),
    } as unknown as AuthService;
    const controller = new AuthController(auth);
    const res = fakeRes();
    const req = {
      headers: {
        cookie:
          'wp_oauth=' + encodeURIComponent(JSON.stringify({ state: 'st', codeVerifier: 'v' })),
      },
    };

    await controller.googleCallback('spent-code', 'st', undefined as unknown as string, req, res);

    expect(res.redirect).toHaveBeenCalledWith(expect.stringMatching(/^https?:\/\//));
    expect(res.clearCookie).toHaveBeenCalledWith('wp_oauth', { path: '/auth' });
    // And emphatically NOT a session: the winning request owns the refresh cookie.
    expect(res.cookie).not.toHaveBeenCalled();
  });
});

describe('AuthController returning to the page that asked for sign-in (ADR-0245)', () => {
  const PAGE = '/assistant/permission/abc-123_X';
  const auth = {
    beginGoogleAuth: () => ({ url: 'https://google.example', state: 'st', codeVerifier: 'v' }),
    handleGoogleCallback: vi.fn().mockResolvedValue({ accessToken: 'a', refreshToken: 'r' }),
  } as unknown as AuthService;
  const controller = new AuthController(auth);
  const cookie = (withTransaction: boolean, page: string) =>
    [
      withTransaction &&
        `wp_oauth=${encodeURIComponent(JSON.stringify({ state: 'st', codeVerifier: 'v' }))}`,
      `wp_return=${encodeURIComponent(page)}`,
    ]
      .filter(Boolean)
      .join('; ');

  const callback = async (header: string) => {
    const res = fakeRes();
    const none = undefined as unknown as string;
    await controller.googleCallback('code', 'st', none, { headers: { cookie: header } }, res);
    return new URL(res.redirect.mock.calls[0][0] as string);
  };

  it('goes back after signing in, and again when the answer arrives a second time', async () => {
    expect((await callback(cookie(true, PAGE))).pathname).toBe(PAGE);
    expect((await callback(cookie(false, PAGE))).pathname).toBe(PAGE);
  });

  it.each([
    '//evil.example/x',
    'https://evil.example',
    '/assistant/permission/a/../../x',
    '/trips',
  ])('neither stores nor follows %s', async (page) => {
    const res = fakeRes();
    controller.beginGoogleAuth(res, page);
    expect(res.cookie.mock.calls.map(([name]) => name as string)).toEqual(['wp_oauth']);
    expect(res.clearCookie).toHaveBeenCalledWith('wp_return', { path: '/auth' });

    const to = await callback(cookie(true, page));
    expect(to.host).toBe(new URL((await callback(cookie(true, ''))).href).host);
    expect(to.pathname).toBe('/');
  });

  it('asks Google which account only when told to', () => {
    vi.stubEnv('GOOGLE_CLIENT_ID', 'x');
    vi.stubEnv('GOOGLE_OAUTH_REDIRECT_URI', 'http://localhost/cb');
    const real = new AuthController(new AuthService({} as never, {} as never));
    const prompt = (chooseAccount?: string) => {
      const res = fakeRes();
      real.beginGoogleAuth(res, PAGE, chooseAccount);
      return new URL(res.redirect.mock.calls[0][0] as string).searchParams.get('prompt');
    };
    expect(prompt('1')).toBe('select_account');
    expect(prompt()).toBeNull();
    vi.unstubAllEnvs();
  });

  it('forgets the page when the next sign-in did not ask for one', () => {
    const asked = fakeRes();
    controller.beginGoogleAuth(asked, PAGE);
    expect(asked.cookie).toHaveBeenCalledWith('wp_return', PAGE, expect.anything());
    const plain = fakeRes();
    controller.beginGoogleAuth(plain);
    expect(plain.clearCookie).toHaveBeenCalledWith('wp_return', { path: '/auth' });
  });
});
