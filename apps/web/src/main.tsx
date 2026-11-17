import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { applyTheme, useUI } from "./store/ui";
import { boot } from "./lib/boot";
import { trackVisualViewport } from "./lib/viewport";
import { CLERK_PUBLISHABLE_KEY, clerkEnabled } from "./lib/auth";

applyTheme(useUI.getState().theme);
trackVisualViewport();

const root = createRoot(document.getElementById("root")!);

if (clerkEnabled()) {
  // Accounts: sign in first, then boot as that user in their active workspace.
  const AuthRoot = lazy(() => import("./components/AuthRoot").then((m) => ({ default: m.AuthRoot })));
  const start = () => void boot();
  root.render(
    <StrictMode>
      <Suspense fallback={null}>
        <AuthRoot publishableKey={CLERK_PUBLISHABLE_KEY} onSignedIn={start}>
          <App />
        </AuthRoot>
      </Suspense>
    </StrictMode>,
  );
} else {
  void boot();
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
