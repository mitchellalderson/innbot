// The workspace switcher and the signed-in user, in the sidebar footer (Clerk mode only). The
// switcher lists the user's personal workspace and their orgs; choosing one reloads into it.
// Sign out is in the user menu.
import { OrganizationSwitcher, UserButton } from "@clerk/react";
import { clerkAppearance } from "./AuthRoot";

export default function AccountFooter() {
  return (
    <div className="mb-1 flex items-center gap-2 px-1">
      <div className="min-w-0 flex-1">
        <OrganizationSwitcher
          hidePersonal={false}
          afterSelectOrganizationUrl="/"
          afterSelectPersonalUrl="/"
          afterCreateOrganizationUrl="/"
          appearance={{ ...clerkAppearance, elements: { ...clerkAppearance.elements, rootBox: { width: "100%" }, organizationSwitcherTrigger: { width: "100%", justifyContent: "space-between", padding: "4px 6px" } } } as never}
        />
      </div>
      <UserButton appearance={clerkAppearance as never} />
    </div>
  );
}
