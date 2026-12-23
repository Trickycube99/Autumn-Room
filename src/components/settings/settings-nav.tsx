import Link from "next/link";

export type SettingsNavActive =
  "overview" | "printers" | "statuses" | "integrations" | "feature-flags";

const NAV_ITEMS: Array<{
  id: string;
  href: string;
  label: string;
  match?: SettingsNavActive;
}> = [
  {
    id: "business",
    href: "/settings#business-profile",
    label: "Business profile",
    match: "overview",
  },
  { id: "hours", href: "/settings#operating-hours", label: "Operating hours" },
  { id: "tax", href: "/settings#tax-configuration", label: "Tax configuration" },
  { id: "printers", href: "/settings/printers", label: "Printers", match: "printers" },
  {
    id: "statuses",
    href: "/settings/statuses",
    label: "Order statuses & targets",
    match: "statuses",
  },
  {
    id: "integrations",
    href: "/settings/integrations",
    label: "Integrations",
    match: "integrations",
  },
  {
    id: "flags",
    href: "/settings/feature-flags",
    label: "Feature flags",
    match: "feature-flags",
  },
];

export function SettingsNav({ active }: { active: SettingsNavActive }) {
  return (
    <nav
      aria-label="Settings navigation"
      className="flex flex-wrap gap-2 rounded-md border border-border bg-card p-2"
    >
      {NAV_ITEMS.map((item) => {
        const isActive = item.match === active;
        return (
          <Link
            key={item.id}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
              isActive ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-secondary"
            }`}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
