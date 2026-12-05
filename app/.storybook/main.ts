import type { StorybookConfig } from "@storybook/react-vite";

/*
 * Stories sit next to the components they show, as `*.stories.tsx`.
 *
 * A separate Vite config, not the app's: that one starts the route generator and announces the
 * server's port to the page, neither of which a component in isolation wants.
 */
const config: StorybookConfig = {
  stories: ["../src/**/*.stories.@(ts|tsx)"],
  framework: {
    name: "@storybook/react-vite",
    options: { builder: { viteConfigPath: ".storybook/vite.config.ts" } },
  },
};

export default config;
