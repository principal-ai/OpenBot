import { createFileRoute, redirect } from "@tanstack/react-router";
import { ConnectScreen } from "@/components/oauth/connect-screen";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { searchTextEntry } from "@/lib/search-text";

/**
 * Where an app that signs in with Principal AI, Claude for one, asks what it may do.
 *
 * Its own route and not under the signed-in layout, because that layout sends somebody who is not
 * signed in to sign-in and forgets where they were going. This one sends them with the request, and
 * sign-in brings them back (see `resumeUrlFor`).
 */
export const Route = createFileRoute("/connect")({
  validateSearch: (search: Record<string, unknown>): { request?: string } =>
    searchTextEntry("request", search.request),
  beforeLoad: async ({ context, search }) => {
    const user = await context.queryClient.ensureQueryData(
      currentUserQueryOptions(),
    );
    if (!user)
      throw redirect({
        to: "/sign",
        search: search.request ? { request: search.request } : {},
      });
  },
  component: function ConnectRoute() {
    const { request } = Route.useSearch();
    return request ? (
      <ConnectScreen id={request} />
    ) : (
      <main className="flex min-h-svh items-center justify-center p-4 text-sm">
        There is nothing to connect. Go back to the app and try again.
      </main>
    );
  },
});
