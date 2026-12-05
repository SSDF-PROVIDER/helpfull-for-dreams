import type { MetadataRoute } from "next";

// Makes the app installable ("Add to home screen"): its name, colours and icons.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "SSDF Student Welfare Fund",
    short_name: "SSDF",
    description: "Alumni-funded welfare fund for college students",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#f4f8f9",
    theme_color: "#0a5e6c",
    lang: "en",
    categories: ["education", "finance"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
