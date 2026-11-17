// Clerk mode only (VITE_CLERK_PUBLISHABLE_KEY). Signs the user in, hands the session token to the API
// client, then boots the app. Switching workspace (org or personal) reloads, so every store, stream
// and cache starts clean in the new workspace.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ClerkProvider, SignIn, SignUp, useAuth } from "@clerk/react";
import { setTokenGetter } from "../lib/auth";
import { Spinner } from "./ui";

/** Clerk's components drawn with the design-system tokens. */
export const clerkAppearance = {
  variables: {
    colorPrimary: "var(--accent)",
    colorBackground: "var(--surface-1)",
    colorForeground: "var(--text)",
    colorMutedForeground: "var(--text-muted)",
    colorMuted: "var(--surface-2)",
    colorInput: "var(--surface-2)",
    colorInputForeground: "var(--text)",
    colorBorder: "var(--border-subtle)",
    colorDanger: "var(--danger)",
    colorPrimaryForeground: "var(--text-on-accent)",
    colorNeutral: "var(--text)",
    colorRing: "var(--accent)",
    fontFamily: "var(--font-sans)",
    fontSize: "14px",
    borderRadius: "var(--radius-md)",
  },
  elements: {
    card: { boxShadow: "none", border: "1px solid var(--border-subtle)" },
    footer: { background: "var(--surface-1)" },
  },
} as const;

export function AuthRoot({ publishableKey, children, onSignedIn }: { publishableKey: string; children: ReactNode; onSignedIn: () => void }) {
  return (
    <ClerkProvider publishableKey={publishableKey} appearance={clerkAppearance as never} afterSignOutUrl="/" telemetry={false}>
      <Gate onSignedIn={onSignedIn}>{children}</Gate>
    </ClerkProvider>
  );
}

function Gate({ children, onSignedIn }: { children: ReactNode; onSignedIn: () => void }) {
  const { isLoaded, isSignedIn, getToken, orgId } = useAuth();
  const booted = useRef(false);
  const workspace = useRef<string | null | undefined>(undefined);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    setTokenGetter(() => getToken());
    if (!booted.current) {
      booted.current = true;
      workspace.current = orgId ?? null;
      onSignedIn();
      setReady(true);
    } else if (workspace.current !== (orgId ?? null)) {
      // Another workspace: start over in it.
      location.reload();
    }
  }, [isLoaded, isSignedIn, getToken, orgId, onSignedIn]);

  useEffect(() => {
    if (isLoaded && !isSignedIn) setTokenGetter(null);
  }, [isLoaded, isSignedIn]);

  if (!isLoaded) return <Centered><Spinner /></Centered>;
  if (!isSignedIn) return <SignInScreen />;
  return ready ? <>{children}</> : <Centered><Spinner /></Centered>;
}

function SignInScreen() {
  const [mode, setMode] = useState<"in" | "up">(location.hash.startsWith("#/sign-up") ? "up" : "in");
  useEffect(() => {
    const on = () => setMode(location.hash.startsWith("#/sign-up") ? "up" : "in");
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return (
    <Centered>
      <div className="flex flex-col items-center gap-6">
        <div className="text-center">
          <h1 className="font-display text-xl text-text">innbot</h1>
          <p className="mt-1 text-sm text-muted">{mode === "in" ? "Sign in to your workspace." : "Create your account."}</p>
        </div>
        {mode === "in" ? (
          <SignIn routing="hash" signUpUrl="#/sign-up" />
        ) : (
          <SignUp routing="hash" signInUrl="#/sign-in" />
        )}
      </div>
    </Centered>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex min-h-screen items-center justify-center bg-bg px-4 py-10">{children}</div>;
}
