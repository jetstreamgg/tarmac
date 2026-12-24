import { QueryClient } from '@tanstack/react-query';

/**
 * The app's single react-query client. In its own leaf module (not `pages/App`)
 * so code outside the React tree can use the same cache without pulling in the
 * whole provider graph.
 */
export const queryClient = new QueryClient();
