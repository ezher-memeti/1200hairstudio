import createNextIntlPlugin from "next-intl/plugin";
const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");
/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Suppress private bearer paths and customer OAuth callback codes in local request logs. Platform logs need operator controls.
  logging: { incomingRequests: { ignore: [/\/booking\/manage\//, /\/api\/calendar\/(?:customer|admin)-feed\//, /\/api\/customer\/integrations\/google-calendar\/callback/] } },
  async headers() { return [
    ...["/booking/manage/:token", "/:locale/booking/manage/:token"].map(source => ({source, headers:[{key:"Referrer-Policy",value:"no-referrer"},{key:"Cache-Control",value:"private, no-store"}]})),{ source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }, { key: "Service-Worker-Allowed", value: "/" }] }]; },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'rqavijckrxkecaxnyiex.supabase.co',
        port: '',
        pathname: '/storage/v1/object/public/**',
      },
    ],
  },
};

export default withNextIntl(nextConfig);
