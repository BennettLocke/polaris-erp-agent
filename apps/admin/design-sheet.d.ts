import type { ReactNode } from "react";

export type SheetData = {
  manifest: Record<string, unknown>;
  styles: Array<{ name: string; items: Record<string, unknown>[] }>;
  customerName: string;
  expiresAt: number;
  note?: string;
};

export function DesignSheet(props: { data: SheetData; actions?: ReactNode }): ReactNode;
