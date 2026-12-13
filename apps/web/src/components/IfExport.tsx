import type { ReactNode } from 'react';
import { useAuth } from '../lib/auth';

/** ADR-140: shows its children only to someone who may take reports away (`report.export`). The server checks regardless. */
export function IfExport({ children }: { children: ReactNode }) {
  return useAuth().can('report.export') ? <>{children}</> : null;
}
