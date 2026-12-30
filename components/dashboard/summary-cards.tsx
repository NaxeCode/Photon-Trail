import {
  Badge,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@stargazers-stella/cosmic-ui";
import { formatCurrency } from "@/lib/utils";
import type { CurrencySummary } from "@/lib/data";

export function SummaryCards({ totalSpend, isoCurrencyCode, categories }: CurrencySummary) {
  const topCategory = categories.reduce<(typeof categories)[number] | undefined>(
    (top, category) => category.total > (top?.total ?? 0) ? category : top,
    undefined,
  );
  const avg = categories.length ? totalSpend / categories.length : 0;

  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <Card className="glass">
        <CardHeader className="space-y-2">
          <Badge variant="glow" className="w-fit bg-brand-500/10 text-brand-100">
            Net spend
          </Badge>
          <CardTitle className="text-2xl font-semibold">
            {formatCurrency(totalSpend, isoCurrencyCode)}
          </CardTitle>
          <CardDescription className="text-sm text-slate-300">
            Posted debits minus credits. Pending charges are excluded.
          </CardDescription>
        </CardHeader>
      </Card>
      <Card className="glass">
        <CardHeader className="space-y-2">
          <Badge variant="outline" className="w-fit">
            Top category
          </Badge>
          <CardTitle className="text-xl">
            {topCategory ? topCategory.category : "No net spending"}
          </CardTitle>
          <CardDescription className="text-sm text-slate-300">
            {topCategory ? formatCurrency(topCategory.total, isoCurrencyCode) : "No positive category totals"}
          </CardDescription>
        </CardHeader>
      </Card>
      <Card className="glass">
        <CardHeader className="space-y-2">
          <Badge variant="outline" className="w-fit">
            Average per category
          </Badge>
          <CardTitle className="text-xl">{formatCurrency(avg, isoCurrencyCode)}</CardTitle>
          <CardDescription className="text-sm text-slate-300">
            Based on {categories.length || "0"} categories in view
          </CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}
