import { Card, CardContent, CardHeader, CardTitle } from "@stargazers-stella/cosmic-ui";
import { formatCurrency } from "@/lib/utils";

type TimelineProps = {
  timeline: Record<string, number>;
  currency: string;
};

export function Timeline({ timeline, currency }: TimelineProps) {
  const entries = Object.entries(timeline);
  const max = entries.reduce((peak, [, value]) => Math.max(peak, Math.abs(value)), 0.01);

  return (
    <Card className="glass">
      <CardHeader>
        <CardTitle className="text-lg">Timeline</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex h-36 items-end gap-1">
          {entries.map(([date, value]) => (
            <div
              key={date}
              className={`flex-1 rounded-md ${value < 0 ? "bg-emerald-400" : "bg-brand-400/70"}`}
              style={{ height: `${(Math.abs(value) / max) * 100}%` }}
              title={`${date}: ${formatCurrency(value, currency)}`}
            />
          ))}
        </div>
        <div className="mt-3 flex justify-between text-xs text-slate-400">
          <span>{entries[0]?.[0]}</span>
          {entries.some(([, value]) => value < 0) && <span className="text-emerald-400">Net credit</span>}
          <span>{entries[entries.length - 1]?.[0]}</span>
        </div>
      </CardContent>
    </Card>
  );
}
