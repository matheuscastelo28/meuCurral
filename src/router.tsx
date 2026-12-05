import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";
import { tiposDeTransicao } from "./lib/transicao-tela";

export const getRouter = () => {
  const queryClient = new QueryClient();

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreloadStaleTime: 0,
    // Troca de tela com transição (fade + deslize), onde o navegador suporta.
    defaultViewTransition: {
      types: ({ fromLocation, toLocation, pathChanged }) =>
        pathChanged ? tiposDeTransicao(fromLocation?.pathname, toLocation.pathname) : false,
    },
  });

  return router;
};
