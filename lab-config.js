// Set this to the WSS URL of your Wisp gateway when self-hosting.
export const internetRelay = 'wss://wisp.mercurywork.shop/';

// Local chunks are preferred on standalone deployments.
export const diskAssets = new URL("./assets/", import.meta.url).href;
