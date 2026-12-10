import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { browserSurfacePolicy } from "../config/hostSurface";

const ROBOTS_SELECTOR = 'meta[data-lume-surface-robots="true"]';

export function SurfaceMetadata() {
  const { pathname } = useLocation();
  const noindex = browserSurfacePolicy().noindex;
  useEffect(() => {
    let robots = document.head.querySelector<HTMLMetaElement>(ROBOTS_SELECTOR);
    if (noindex) {
      if (!robots) {
        robots = document.createElement("meta");
        robots.setAttribute("data-lume-surface-robots", "true");
        document.head.appendChild(robots);
      }
      robots.setAttribute("name", "robots");
      robots.setAttribute("content", "noindex,nofollow");
    } else if (robots) {
      robots.remove();
      robots = null;
    }
    const managed = robots;
    return () => {
      if (managed?.isConnected) managed.remove();
    };
  }, [pathname, noindex]);
  return null;
}
