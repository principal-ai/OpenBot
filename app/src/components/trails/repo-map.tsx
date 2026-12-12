import { ThemeProvider, theme } from "@principal-ade/industry-theme";
import {
  ArchitectureMapHighlightLayers,
  type CityData,
  type HighlightLayer,
  MultiVersionCityBuilder,
} from "@principal-ai/file-city-react";
import { GitFileTreeBuilder } from "@principal-ai/repository-abstraction";
import { useMemo, useState } from "react";
import { isDark, type MapLayer } from "./map-colors";

/*
 * The repository drawn as a File City map, with one highlight layer per subsystem model.
 *
 * Loaded lazily by the grouping screen: the map package brings its 3D renderer along, and no other
 * screen should pay for that.
 */

/** The map is a canvas, so it takes its colours as values and cannot read the page's tokens. */
const SURFACE = {
  light: { canvas: "#ffffff", directory: "#f4f4f5", building: "#dcdcde" },
  dark: { canvas: "#191919", directory: "#232323", building: "#3d3d3d" },
};

function buildCity(files: Record<string, number>): CityData {
  const tree = new GitFileTreeBuilder().build({
    files: Object.entries(files).map(([path, size]) => ({ path, size })),
    rootPath: "/repo",
    commitSha: "fixture",
    branch: "main",
  });
  return MultiVersionCityBuilder.build(new Map([["working", tree]])).unionCity;
}

export default function RepoMap({
  files,
  layers,
}: {
  /** Every file on the map: its path in the repository and its size in bytes. */
  files: Record<string, number>;
  layers: MapLayer[];
}) {
  const city = useMemo(() => buildCity(files), [files]);
  const [hovered, setHovered] = useState<string | null>(null);
  const surface = SURFACE[isDark() ? "dark" : "light"];

  const highlightLayers = useMemo<HighlightLayer[]>(
    () =>
      layers
        .filter((layer) => layer.files.length > 0)
        .map((layer, index) => ({
          id: layer.id,
          name: layer.name,
          enabled: true,
          color: layer.color,
          opacity: 1,
          // Lower draws later, so the first model wins a file two models touch.
          priority: -index,
          items: layer.files.map((path) => ({
            path,
            type: "file" as const,
            renderStrategy: "fill" as const,
          })),
        })),
    [layers],
  );

  const touching = hovered
    ? layers.filter((layer) => layer.files.includes(hovered))
    : [];

  return (
    <ThemeProvider theme={theme}>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1">
          <ArchitectureMapHighlightLayers
            canvasBackgroundColor={surface.canvas}
            cityData={city}
            defaultBuildingColor={surface.building}
            defaultDirectoryColor={surface.directory}
            enableZoom
            fileColorLayers={[]}
            fullSize
            highlightLayers={highlightLayers}
            maxCanvasSize={2048}
            onBuildingHover={(building) => setHovered(building?.path ?? null)}
            showFileNames={false}
            showFileTypeIcons={false}
          />
        </div>
        <p className="truncate border-border border-t px-4 py-2 text-muted-foreground text-xs">
          {hovered
            ? `${hovered}${touching.length > 0 ? ` · ${touching.map((layer) => layer.name).join(", ")}` : " · No trail touches it"}`
            : "Point at a file to see its path and the models that touch it."}
        </p>
      </div>
    </ThemeProvider>
  );
}
