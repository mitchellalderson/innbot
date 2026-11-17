// Accounts on the web side. With VITE_CLERK_PUBLISHABLE_KEY set the app signs in with Clerk and every
// API call carries the session token; without it (AUTH_MODE=none on the server) nothing changes.
// Mock mode (?mock=1) never uses Clerk.
export const CLERK_PUBLISHABLE_KEY: string = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY ?? "";

export const isMockRequested = () => import.meta.env.VITE_MOCK === "1" || new URLSearchParams(location.search).has("mock");

export const clerkEnabled = () => !!CLERK_PUBLISHABLE_KEY && !isMockRequested();

type TokenGetter = () => Promise<string | null>;
let getToken: TokenGetter | null = null;

/** Set by the Clerk root once signed in. Clerk refreshes short-lived tokens itself; we ask per request. */
export const setTokenGetter = (fn: TokenGetter | null) => {
  getToken = fn;
};

/** Headers that authenticate one request. Empty without accounts. */
export const authHeaders = async (): Promise<Record<string, string>> => {
  const token = getToken ? await getToken().catch(() => null) : null;
  return token ? { authorization: `Bearer ${token}` } : {};
};
