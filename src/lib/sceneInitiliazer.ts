//@ts-ignore
import Stats from 'stats.js'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { World } from './World'
import { Walker } from './Walker'
import { Wearable } from './wearables/Wearable'
import { isViewMode } from './utils/featureFlags'
import SpatialSound from './SpatialSounds'
import { AdaptiveResolution, quality } from './quality'

export const CONSTANTS= {
	maxDistance: 40,
	// Close enough for the Skybud close-up (0.8)
	minDistance: 0.4
}

const BASE_FOV = 30
/**
 * The scene is framed for landscape screens. On narrower (portrait) screens
 * keep the same horizontal field of view instead, so phones see the whole
 * island rather than a cropped middle.
 */
const fovForAspect = (aspect: number) => {
	const REFERENCE_ASPECT = 1.25
	if (aspect >= REFERENCE_ASPECT) return BASE_FOV
	const halfTan = Math.tan(THREE.MathUtils.degToRad(BASE_FOV / 2)) * (REFERENCE_ASPECT / aspect)
	return Math.min(68, THREE.MathUtils.radToDeg(2 * Math.atan(halfTan)))
}

export function sceneInitializer(
) {

	//"editor-scene"
	const canvasRef = document.getElementById('canvas-render') as HTMLCanvasElement
	if (!canvasRef) throw new Error('Canvas not found')

	let stats:Stats = null!

	stats = new Stats();
	stats.showPanel( 0 ); // 0: fps, 1: ms, 2: mb, 3+: custom
	stats.dom.id= 'stats.fps'
	stats.dom.style.display = 'none'
	document.body.appendChild( stats.dom );
	

	const scene = new THREE.Scene()
	// World matrices are updated once per frame in the render loop
	scene.matrixWorldAutoUpdate = false

	scene.environmentIntensity = 0.5

	// const ambientLight = new THREE.AmbientLight(0xffffff, 0.8)
	// scene.add(ambientLight)

	// const directionalLight = new THREE.DirectionalLight(0xffffff, 0.8)
	// // rotate the directional light to be a key light
	// directionalLight.position.set(0, 1.5, 0.5)
	// directionalLight.castShadow = true
	// directionalLight.shadow.mapSize.width = 512
	// directionalLight.shadow.mapSize.height = 512

	// const directionalLight2 = new THREE.DirectionalLight(0xffffff, 0.8)
	// // rotate the directional light to be a key light
	// directionalLight2.position.set(0, 3, 1)
	// directionalLight2.target.position.set(0, 1.5, 0)
	// directionalLight2.castShadow = true
	// directionalLight2.shadow.mapSize.width = 512
	// directionalLight2.shadow.mapSize.height = 512
	// directionalLight2.shadow.radius = 1.0
	// directionalLight2.shadow.bias = -0.005;

	// scene.add(directionalLight,directionalLight2)

	const camera = new THREE.PerspectiveCamera(
		BASE_FOV,
		canvasRef.clientWidth / canvasRef.clientHeight,
		0.1,
		500,
	);
	
	const renderer = new THREE.WebGLRenderer({
		canvas: canvasRef,
		antialias: quality.antialias,
		// The sky dome covers the whole background, no need for an alpha canvas
		alpha: false,
		powerPreference: 'high-performance',
		stencil: false,
	})

	// Neutral keeps the low-poly palette's colors true (ACES washes them toward grey/orange)
	renderer.toneMapping = THREE.NeutralToneMapping
	renderer.toneMappingExposure = 1.0
	renderer.shadowMap.enabled = quality.shadowMapSize > 0
	renderer.shadowMap.type = quality.softShadows ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap
	// Shadows are refreshed on our own schedule (see the render loop)
	renderer.shadowMap.autoUpdate = false
	renderer.shadowMap.needsUpdate = true
    camera.position.set(0, 2*4, 5*5)
	// Not lower: a tiny near plane wastes depth precision and makes far surfaces flicker
	camera.near = 0.05
	camera.updateProjectionMatrix()
	const controls = new OrbitControls(camera, renderer.domElement)
	controls.minDistance = CONSTANTS.minDistance
	controls.maxDistance = CONSTANTS.maxDistance
    controls.autoRotate = isViewMode

	if(isViewMode){
		controls.maxDistance = 30
		controls.rotateSpeed = 0.5
		controls.autoRotateSpeed = 0.5
		controls.maxPolarAngle = (Math.PI / 2)
	}

	controls.enablePan =true

	controls.enableZoom =true

	controls.target = new THREE.Vector3(0, 2, 0)
	controls.enableDamping = true
	controls.dampingFactor = 0.1

	camera.userData={
		initPosition:camera.position.clone(),
		initRotation:camera.rotation.clone(),
		controlTarget:controls.target.clone(),
	}
	SpatialSound.attachListenerToCamera(camera)
	const adaptiveResolution = new AdaptiveResolution(renderer)
	const handleResize = () => {
		renderer.setSize(window.innerWidth, window.innerHeight)
		camera.aspect = window.innerWidth / window.innerHeight
		camera.fov = fovForAspect(camera.aspect)
		camera.updateProjectionMatrix()
	}
	handleResize()
	window.addEventListener('resize', handleResize)
	renderer.outputColorSpace = THREE.SRGBColorSpace
	renderer.setClearColor(0x0b1030, 1)

	const clock = new THREE.Clock()
	const world = new World(scene,controls,camera)
	world.load()
	if (import.meta.env.DEV) (window as any).__skybuds = { scene, renderer, camera, world, controls, Walker }

	const frustrum = new THREE.Frustum()
	Walker.frustrum = frustrum
	let matrix = new THREE.Matrix4()
	let frame = 0
	const animate = () => {
		stats && stats.begin()

		requestAnimationFrame(animate)
		const rawDelta = clock.getDelta()
		// Clamp so a backgrounded tab doesn't make everything jump when it comes back
		const delta = Math.min(rawDelta, 0.1)
		adaptiveResolution.update(rawDelta)

		controls?.update(delta)
		camera.updateMatrixWorld()
		frustrum.setFromProjectionMatrix(
			matrix.multiplyMatrices(
				camera.projectionMatrix,
				camera.matrixWorldInverse
			)
		)
		world.dayNightCycle.pixelRatio = adaptiveResolution.pixelRatio
		world.dayNightCycle.setShadowFocus(controls.target, camera.position.distanceTo(controls.target))
		world.update(delta)
		// Walkers update in the render loop (not a separate timer) so motion is smooth
		Walker.updateWalkers(delta, frustrum)
		// After walkers moved, so a followed Skybud is tracked without lag
		world.cameraRig.update(delta)
		// One world-matrix pass for the whole scene, then attach props to the
		// (now up to date) bones. The renderer is told not to redo it.
		scene.updateMatrixWorld()
		Wearable.updateAll(true)
		Walker.updateAttachments()

		frame++
		if (frame % quality.shadowUpdateInterval === 0) {
			renderer.shadowMap.needsUpdate = true
		}
		renderer.render(scene, camera)
		stats && stats.end()
	}

	animate()
	Walker.loadRoot(scene)

	const handleMouseClick = (event: MouseEvent)=>{
		const rect = canvasRef.getBoundingClientRect()
		const mousex = ((event.clientX - rect.left) / rect.width) * 2 - 1
		const mousey = -((event.clientY - rect.top) / rect.height) * 2 + 1
		Walker.pickFromMouseClick(mousex,mousey)
	}
	if(!isViewMode){
		canvasRef.addEventListener('click', handleMouseClick)
	}


	return {
		scene,
		camera,
        world,
		controls,
		sceneElements:scene,
		clock,
	}
}

const min = new THREE.Vector3(0, 0.0, 0)
const max = new THREE.Vector3(0, 1.6, 0)

// const setTarget = (controls:OrbitControls,scene:THREE.Scene)=>{
// 	if(!controls) return

// 	const target = controls.target.clone()
// 	const distance = controls.getDistance()
// 	// console.log('distance',distance)
// 	let maxDistance = controls.maxDistance
// 	let minDistance = controls.minDistance
// 	if(maxDistance === minDistance) {
// 		maxDistance = CONSTANTS.maxDistance
// 		minDistance = CONSTANTS.minDistance
// 	}
// 	// get the lerp ratio of distance between min and max distance
// 	const ratio = (distance - minDistance) / (maxDistance - minDistance)
	
// 	const newTarget = new THREE.Vector3(0, min.y + (max.y-min.y) * (1-ratio), 0)
// 	if(newTarget.y === target.y) return

// 	// move the trget y position to the camera y position
// 	controls.target.y = newTarget.y

// }
