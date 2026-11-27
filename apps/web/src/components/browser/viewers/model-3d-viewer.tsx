import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { Box, Grid3x3, Maximize2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";

export default function Model3dViewer({
  url,
  ext,
  fullscreen = false,
  onExpand,
}: {
  url: string;
  ext: "glb" | "gltf" | "stl" | "obj";
  fullscreen?: boolean;
  onExpand?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const initialCamPos = useRef<THREE.Vector3>(new THREE.Vector3(3, 2, 3));
  const rootGroupRef = useRef<THREE.Object3D | null>(null);

  const [wireframe, setWireframe] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const root = rootGroupRef.current;

    if (!root) return;
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];

        for (const m of mats) {
          if (
            m instanceof THREE.MeshStandardMaterial ||
            m instanceof THREE.MeshBasicMaterial ||
            m instanceof THREE.MeshLambertMaterial ||
            m instanceof THREE.MeshPhongMaterial ||
            m instanceof THREE.MeshPhysicalMaterial
          ) {
            m.wireframe = wireframe;
          }
        }
      }
    });
  }, [wireframe]);

  useEffect(() => {
    const container = containerRef.current;

    if (!container) return;

    let cancelled = false;
    let rafId = 0;
    setLoading(true);
    setError(null);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controlsRef.current = controls;

    // Studio lighting
    scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    const dir1 = new THREE.DirectionalLight(0xffffff, 1.2);
    dir1.position.set(5, 10, 7);
    scene.add(dir1);
    const dir2 = new THREE.DirectionalLight(0xff7a45, 0.5);
    dir2.position.set(-6, -4, -5);
    scene.add(dir2);

    const resize = () => {
      const w = Math.max(container.clientWidth, 1);
      const h = Math.max(container.clientHeight, 1);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const frameObject = (object: THREE.Object3D) => {
      const box = new THREE.Box3().setFromObject(object);
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 0.001);

      object.position.sub(center);
      const dist = maxDim * 1.9;
      camera.position.set(dist * 0.75, dist * 0.55, dist);
      camera.near = maxDim / 100;
      camera.far = maxDim * 100;
      camera.updateProjectionMatrix();
      initialCamPos.current.copy(camera.position);

      controls.target.set(0, 0, 0);
      controls.update();

      const grid = new THREE.GridHelper(maxDim * 2.2, 12, 0x555555, 0x2c2c2c);
      grid.position.y = -size.y / 2;
      scene.add(grid);

      rootGroupRef.current = object;
      scene.add(object);
    };

    const loadModel = async () => {
      if (ext === "glb" || ext === "gltf") {
        const loader = new GLTFLoader();
        const gltf = await loader.loadAsync(url);

        if (!cancelled) frameObject(gltf.scene);
      } else if (ext === "stl") {
        const loader = new STLLoader();
        const geom = await loader.loadAsync(url);
        geom.computeVertexNormals();

        const mesh = new THREE.Mesh(
          geom,
          new THREE.MeshStandardMaterial({
            color: 0xd9e0dc,
            roughness: 0.45,
            metalness: 0.15,
          }),
        );

        if (!cancelled) frameObject(mesh);
      } else {
        const loader = new OBJLoader();
        const obj = await loader.loadAsync(url);
        obj.traverse((child) => {
          if (child instanceof THREE.Mesh && !child.material) {
            child.material = new THREE.MeshStandardMaterial({
              color: 0xd9e0dc,
              roughness: 0.5,
            });
          }
        });

        if (!cancelled) frameObject(obj);
      }
    };

    loadModel()
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load 3D model");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };

    animate();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      rootGroupRef.current = null;
    };
  }, [url, ext]);

  const handleReset = () => {
    if (!cameraRef.current || !controlsRef.current) return;
    cameraRef.current.position.copy(initialCamPos.current);
    controlsRef.current.target.set(0, 0, 0);
    controlsRef.current.update();
  };

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-lg border border-border bg-card ${fullscreen ? "h-full" : ""}`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-2.5 py-1.5">
        <div className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
          <Box className="h-3.5 w-3.5 text-foreground" />
          <span>3D Model ({ext.toUpperCase()})</span>
        </div>
        <div className="flex items-center gap-1">
          <HintTooltip content="Toggle wireframe">
            <Button
              variant={wireframe ? "ink" : "ghost"}
              size="icon-xs"
              onClick={() => setWireframe((w) => !w)}
              aria-label="Toggle wireframe"
            >
              <Grid3x3 className="h-3.5 w-3.5" />
            </Button>
          </HintTooltip>
          <HintTooltip content="Reset camera">
            <Button variant="ghost" size="icon-xs" onClick={handleReset} aria-label="Reset camera">
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          </HintTooltip>
          {!fullscreen && onExpand && (
            <HintTooltip content="Expand fullscreen">
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={onExpand}
                aria-label="Expand fullscreen"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </Button>
            </HintTooltip>
          )}
        </div>
      </div>

      <div className={`relative w-full bg-muted/30 ${fullscreen ? "min-h-0 flex-1" : "h-64"}`}>
        <div ref={containerRef} className="h-full w-full" />
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center bg-muted/40 font-mono text-xs text-muted-foreground">
            Loading 3D model...
          </div>
        )}
        {error && (
          <div className="absolute inset-0 flex items-center justify-center bg-muted/60 p-4 text-center font-mono text-xs text-muted-foreground">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
