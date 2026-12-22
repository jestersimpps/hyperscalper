'use client';

import { ServiceProvider } from './ServiceProvider';

export function MinimalServiceProvider({ children }: { children: React.ReactNode }) {
  return <ServiceProvider minimal>{children}</ServiceProvider>;
}
