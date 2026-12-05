import type { Preview } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import "../src/styles.css";

/*
 * Every story gets what a screen gets: a query client, and a router, because a card that links to a
 * Bot (`Link`) throws without one. The router has one route that renders the story, so a link
 * resolves and goes nowhere.
 */
const preview: Preview = {
  parameters: { layout: "centered", controls: { expanded: true } },
  decorators: [
    (Story) => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const root = createRootRoute({ component: () => <Story /> });
      const router = createRouter({
        routeTree: root,
        history: createMemoryHistory({ initialEntries: ["/"] }),
      });
      return (
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      );
    },
  ],
};

export default preview;
