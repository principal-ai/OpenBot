import { ThemeProvider, theme } from "@principal-ade/industry-theme";
import { getFileConfig } from "@principal-ai/file-city-builder";
import {
  type CityData,
  calculateBuildingHeight,
  FileCity3D,
  type FileCity3DHighlightLayer,
  MultiVersionCityBuilder,
} from "@principal-ai/file-city-react";
import { GitFileTreeBuilder } from "@principal-ai/repository-abstraction";
import { QuadraticBezierLine } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CITY_SURFACE, isDark, type MapLayer, mix } from "./map-colors";

/*
 * The repository as a 3D File City, for the screen where a person watches their spec being built.
 *
 * Loaded lazily by that screen: the city brings its 3D renderer along.
 */

const GROW = { startFlat: true, autoStartDelay: null, growDuration: 2400 };

/** One trail drawn over the city: a beam over each of its files and a line from each to the next. */
export type CityTrail = { id: string; color: string; files: string[] };

type Point = { path: string; x: number; z: number };

const BEAM = 1600;
/** The scale of the city's heights, and how long a file takes to rise from flat, in how many steps. */
const SCALE = 9;
const LIFT_MS = 1100;
const LIFT_STEPS = 9;
/** Seconds a trail takes to come in or go out. */
const FADE = 0.7;

/**
 * A trail's beams and lines. They rise and fade in when the trail arrives, and sink and fade out
 * when `leaving`, so one trail hands over to the next without a cut.
 */
function TrailMark({
  points,
  color,
  leaving,
}: {
  points: Point[];
  color: string;
  leaving: boolean;
}) {
  const [at, setAt] = useState(0);
  useFrame((_, delta) =>
    setAt((was) =>
      Math.min(1, Math.max(0, was + ((leaving ? -1 : 1) * delta) / FADE)),
    ),
  );
  const eased = at * at * (3 - 2 * at);
  if (eased === 0) return null;
  return (
    <group>
      {points.map((point) => (
        <mesh
          key={point.path}
          position={[point.x, (BEAM * eased) / 2, point.z]}
          scale={[1, eased, 1]}
        >
          <cylinderGeometry args={[12, 12, BEAM, 12]} />
          <meshBasicMaterial color={color} opacity={0.9 * eased} transparent />
        </mesh>
      ))}
      {points.slice(1).map((to, index) => {
        const from = points[index];
        const reach = Math.hypot(to.x - from.x, to.z - from.z);
        return (
          <QuadraticBezierLine
            color={color}
            end={[to.x, 40, to.z]}
            key={to.path}
            lineWidth={3.5}
            mid={[(from.x + to.x) / 2, 160 + reach * 0.45, (from.z + to.z) / 2]}
            opacity={eased}
            start={[from.x, 40, from.z]}
            transparent
          />
        );
      })}
    </group>
  );
}

function buildCity(files: Record<string, number>): CityData {
  const tree = new GitFileTreeBuilder().build({
    files: Object.entries(files).map(([path, size]) => ({ path, size })),
    rootPath: "/repo",
    commitSha: "fixture",
    branch: "main",
  });
  return MultiVersionCityBuilder.build(new Map([["working", tree]])).unionCity;
}

export default function SpecCity({
  files,
  layers,
  trails = [],
  grown,
  flatFiles,
  sunkFiles,
  ownColor = 0,
  safeArea,
  onHover,
  onReady,
}: {
  /** Every file in the city: its path in the repository and its size in bytes. */
  files: Record<string, number>;
  /** Drawn in order: the first layer wins a file two layers touch. */
  layers: MapLayer[];
  trails?: CityTrail[];
  /** False while the repository is still being read: the city lies flat, then rises. */
  grown: boolean;
  /** The files drawn flat and pale: the tests set aside so far. */
  flatFiles: string[];
  /**
   * The files that lie flat because nothing is known about them yet. They keep whatever colour the
   * layers give them. A file taken out of this list rises to its height over a moment.
   */
  sunkFiles?: string[];
  /** How much of its own colour every file shows, the one File City gives its kind: 1 is all, 0 is none. */
  ownColor?: number;
  /** The part of the canvas something else covers, as fractions, so the city is framed clear of it. */
  safeArea?: { top?: number; bottom?: number; left?: number; right?: number };
  onHover?: (path: string | null) => void;
  /** Called once the first frame of the city has been drawn. */
  onReady?: () => void;
}) {
  const city = useMemo(() => buildCity(files), [files]);
  const surface = CITY_SURFACE[isDark() ? "dark" : "light"];
  const where = useMemo(
    () =>
      new Map<string, Point>(
        city.buildings.map((building) => [
          building.path,
          {
            path: building.path,
            x: building.position.x,
            z: building.position.z,
          },
        ]),
      ),
    [city],
  );

  /* A trail that has just been taken away stays for a moment, marked as leaving, to fade out. */
  const [marks, setMarks] = useState<(CityTrail & { leaving: boolean })[]>([]);
  useEffect(() => {
    setMarks((was) => [
      ...was
        .filter((mark) => !trails.some((trail) => trail.id === mark.id))
        .map((mark) => ({ ...mark, leaving: true })),
      ...trails.map((trail) => ({ ...trail, leaving: false })),
    ]);
    const timer = setTimeout(
      () => setMarks((was) => was.filter((mark) => !mark.leaving)),
      FADE * 1000 + 200,
    );
    return () => clearTimeout(timer);
  }, [trails]);

  /*
   * The city gives a file its height at once, with no easing, so a rise is eased here. The files
   * that have just left `sunkFiles` are held at a height that climbs in steps. The city takes one
   * height for a whole pattern, so they are sorted into bands of similar full height, and each
   * band climbs to its own. At the end the bands are dropped and every file has its true height.
   */
  const sunk = useMemo(() => new Set(sunkFiles ?? []), [sunkFiles]);
  const wasSunk = useRef(sunk);
  const [lift, setLift] = useState<{
    bands: { height: number; paths: Set<string> }[];
    at: number;
  } | null>(null);
  useLayoutEffect(() => {
    const rising = [...wasSunk.current].filter((path) => !sunk.has(path));
    wasSunk.current = sunk;
    if (rising.length === 0) return;
    const full = new Map(
      city.buildings.map((building) => [
        building.path,
        calculateBuildingHeight(building, "linear", SCALE),
      ]),
    );
    const byBand = new Map<number, Set<string>>();
    for (const path of rising) {
      const band = Math.round(Math.log(full.get(path) ?? 2) * 5);
      byBand.set(band, (byBand.get(band) ?? new Set()).add(path));
    }
    const bands = [...byBand.entries()].map(([band, paths]) => ({
      height: Math.exp(band / 5),
      paths,
    }));
    setLift({ bands, at: 0 });
    const began = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const at = Math.min((now - began) / LIFT_MS, 1);
      if (at >= 1) return setLift(null);
      setLift({ bands, at: Math.round(at * LIFT_STEPS) / LIFT_STEPS });
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [sunk, city]);
  const liftAt = lift?.at ?? 1;
  const liftBands = lift?.bands;

  const flat = useMemo(() => {
    const tests = new Set(flatFiles);
    // The city asks a pattern only whether it matches a path, so a set can stand in for one.
    const among = (set: Set<string>) =>
      ({ test: (path: string) => set.has(path) }) as RegExp;
    const eased = 1 - (1 - liftAt) ** 3;
    return [
      { pattern: among(tests), height: 1 },
      { pattern: among(sunk), height: 1 },
      ...(liftBands ?? []).map((band) => ({
        pattern: among(band.paths),
        height: 1 + (band.height - 1) * eased,
      })),
    ];
  }, [flatFiles, sunk, liftBands, liftAt]);

  /* The files by the colour File City gives their kind, so a whole colour can be faded at once. */
  const kinds = useMemo(() => {
    const byColor = new Map<string, string[]>();
    for (const path of Object.keys(files)) {
      const color = getFileConfig(path).color;
      byColor.set(color, [...(byColor.get(color) ?? []), path]);
    }
    return [...byColor.entries()];
  }, [files]);

  const highlightLayers = useMemo<FileCity3DHighlightLayer[]>(
    () =>
      [
        ...layers,
        {
          id: "tests",
          name: "Tests",
          color: surface.test,
          files: flatFiles,
        },
        ...(ownColor > 0
          ? kinds.map(([color, paths]) => ({
              id: `own-${color}`,
              name: color,
              color: /^#[0-9a-f]{6}$/i.test(color)
                ? mix(surface.building, color, ownColor)
                : color,
              files: paths,
            }))
          : []),
      ]
        .filter((layer) => layer.files.length > 0)
        .map((layer, index) => ({
          id: layer.id,
          name: layer.name,
          enabled: true,
          color: layer.color,
          opacity: 1,
          priority: layers.length - index,
          items: layer.files.map((path) => ({
            path,
            type: "file" as const,
            renderStrategy: "fill" as const,
          })),
        })),
    [layers, flatFiles, surface, kinds, ownColor],
  );

  return (
    <ThemeProvider theme={theme}>
      <FileCity3D
        animation={GROW}
        backgroundColor={surface.canvas}
        cityData={city}
        defaultBuildingColor={surface.building}
        flatPatterns={flat}
        height="100%"
        heightScaling="linear"
        highlightLayers={highlightLayers}
        isGrown={grown}
        isolationMode="none"
        linearScale={SCALE}
        safeArea={safeArea}
        onCameraReady={onReady}
        onBuildingHover={(building) => onHover?.(building?.path ?? null)}
        showControls={false}
        showInfoPanel={false}
        textColor={surface.text}
        width="100%"
      >
        {grown
          ? marks.map((mark) => (
              <TrailMark
                color={mark.color}
                key={mark.id}
                leaving={mark.leaving}
                points={mark.files
                  .map((path) => where.get(path))
                  .filter((point): point is Point => point !== undefined)}
              />
            ))
          : null}
      </FileCity3D>
    </ThemeProvider>
  );
}
