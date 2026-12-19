export const isProd = !!import.meta.env.PROD;
export const isDev = !isProd;

export default {
  SERVER_URL: import.meta.env.VITE_SERVER_URL || undefined,
};
