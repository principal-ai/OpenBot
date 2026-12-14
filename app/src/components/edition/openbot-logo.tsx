import { FileCityLogo } from "@principal-ai/logo-component";
import type { Icon, IconProps } from "@tabler/icons-react";
import { forwardRef } from "react";
import { BRAND_COLOR, useFaceSurface } from "@/components/agents/bot-face";

/**
 * Principal AI's own mark: the file-city grid whose lit files spell a P. Drawn where a navigation
 * icon goes, and at any size where the product stands for itself (sign-in, onboarding, a skin's
 * rail). An SVG around the drawing, so every frame sizes it with the same rules it sizes its Tabler
 * icons by; `stroke` is accepted and ignored, because there is no line to draw.
 */
export const PrincipalAILogo = forwardRef<SVGSVGElement, IconProps>(
  ({ size = 24, stroke: _stroke, ...props }, ref) => {
    const surface = useFaceSurface();
    return (
      <svg
        aria-hidden="true"
        height={size}
        ref={ref}
        viewBox="0 0 24 24"
        width={size}
        xmlns="http://www.w3.org/2000/svg"
        {...props}
      >
        <FileCityLogo
          background={surface.panel}
          color={surface.ink}
          height={24}
          mark="P"
          primary={BRAND_COLOR}
          width={24}
        />
      </svg>
    );
  },
) as unknown as Icon;
PrincipalAILogo.displayName = "PrincipalAILogo";
