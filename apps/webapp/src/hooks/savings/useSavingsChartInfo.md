# useSavingsChartInfo

Hook for fetching the daily sUSDS TVL history from the BA Labs data API (`/v1/sky/savings/historic/`). The values are sUSDS only: the legacy DSR is not included, and the series starts when sUSDS launched (2024-09-17). `options.limit` is the number of days back from today.

## Import

```ts
import { useSavingsChartInfo } from '@/hooks';
```

## Usage

```tsx
import { useSavingsChartInfo } from '@/hooks';

function SavingsChartComponent() {
  const { data, error, isLoading, mutate } = useSavingsChartInfo();

  if (isLoading) return <div>Loading...</div>;
  if (error) return <div>Error: {error.message}</div>;

  return (
    <div>
      {data &&
        data.map((entry, index) => (
          <div key={index}>
            <p>Timestamp: {new Date(entry.blockTimestamp * 1000).toLocaleString()}</p>
            <p>Amount: {entry.amount.toString()}</p>
          </div>
        ))}
      <button onClick={() => mutate()}>Refresh Chart</button>
    </div>
  );
}
```

## Return Type

```ts
import { type SavingsChartInfoParsed } from '@/hooks';
```

Returns an object containing:

- `data`: `SavingsChartInfoParsed[] | undefined`
  - The fetched and transformed savings chart information.
- `error`: `any | undefined`
  - Any error that occurred during the fetch.
- `isLoading`: `boolean`
  - Whether the fetch is currently loading.
- `mutate`: `() => void`
  - A function to manually refetch the data.
- `dataSources`: `Array<{ title: string; href: string; onChain: boolean; trustLevel: number }>`
  - An array of data source objects, each containing information about the data source.
