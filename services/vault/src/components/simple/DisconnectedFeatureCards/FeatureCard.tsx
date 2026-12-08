import type { ReactNode } from "react";

interface FeatureCardProps {
  icon: ReactNode;
  title: string;
  body: string;
}

export function FeatureCard({ icon, title, body }: FeatureCardProps) {
  return (
    <div className="bg-background-secondary p-3" data-testid="feature-row">
      <div className="flex w-full items-start gap-2">
        <span className="mt-0.5 shrink-0 text-accent-primary">{icon}</span>
        <div className="min-w-0 flex-1">
          <span className="block text-base tracking-[0.15px] text-accent-primary">
            {title}
          </span>
          <span className="block text-xs leading-[1.66] tracking-[0.4px] text-accent-secondary">
            {body}
          </span>
        </div>
      </div>
    </div>
  );
}
