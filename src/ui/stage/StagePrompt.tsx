import type { ReactNode } from 'react';

/** A question about the mounted package, bottom-center over the stage because the drawer it belongs to is usually closed. */
export function StagePrompt({ slot, icon, title, detail, children }: {
  slot: string;
  icon: ReactNode;
  title: string;
  detail: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className="absolute bottom-2.5 left-1/2 z-3 flex w-max max-w-[min(480px,calc(100%-20px))] -translate-x-1/2 animate-definitions-prompt items-center gap-2.5 rounded-lg border border-accent-edge bg-panel/92 py-2 pr-2 pl-3 shadow-pop backdrop-blur-[8px] motion-reduce:animate-none"
      data-slot={slot}
      role="status"
    >
      {icon}
      <div className="flex min-w-0 flex-col gap-0.5">
        <strong className="text-11 font-[650] text-text">{title}</strong>
        {detail}
      </div>
      <div className="ml-auto flex flex-none items-center gap-1">{children}</div>
    </div>
  );
}
