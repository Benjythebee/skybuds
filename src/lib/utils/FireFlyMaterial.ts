import { ShaderMaterial, AdditiveBlending, Color } from 'three';

/**
 * Options for the FireFlyMaterial constructor.
 */
interface FireFlyMaterialOptions {
	uTime?: number; // Time for animation
	uFireFlyRadius?: number; // Radius for fireflies
	uColor?: Color; // Color for fireflies
	/** World size of a particle quad */
	size?: number;
	/** Minimum on-screen size (radians), keeps particles visible from far away */
	minAngularSize?: number;
	/** How far particles drift around their home position */
	amplitude?: number;
	/** Drift speed multiplier */
	speed?: number;
}

/**
 * FireFlyMaterial class rendering firefly particles with customizable properties.
 */
export class FireFlyMaterial extends ShaderMaterial {
	constructor(options: FireFlyMaterialOptions = {}) {
		// Destructure options with default values
		const {
			uTime = 0,
			uFireFlyRadius = 0.1,
			uColor = new Color('#ffffff'),
			size = 0.05,
			minAngularSize = 0.004,
			amplitude = 0.5,
			speed = 1
		} = options;

		// Call the parent constructor
		super({
			transparent: true,
			depthWrite: false,
			blending: AdditiveBlending,
			uniforms: {
				uTime: { value: uTime },
				uFireFlyRadius: { value: uFireFlyRadius },
				uColor: { value: uColor },
				opacity: { value: 1.0 },
				uSize: { value: size },
				uMinAngular: { value: minAngularSize },
				uAmplitude: { value: amplitude },
				uSpeed: { value: speed }
			},
			vertexShader: `uniform float uTime;
            uniform float uSize;
            uniform float uMinAngular;
            uniform float uAmplitude;
            uniform float uSpeed;
            varying vec2 vUv;
            varying float vOffset;

            void main() {
                float t = uTime * uSpeed;
                float id = float(gl_InstanceID);
                // Each particle wanders on its own slow Lissajous path
                vec3 displacement = vec3(
                    sin(t * 0.9 + id * 1.37) + 0.5 * sin(t * 0.37 + id * 2.1),
                    sin(t * 1.3 + id * 0.73) * 0.6,
                    cos(t * 0.8 + id * 1.91) + 0.5 * cos(t * 0.43 + id * 0.6)
                ) * uAmplitude * 0.6;

                vec4 finalPosition = viewMatrix * modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
                finalPosition.xyz += mat3(viewMatrix) * displacement;

                // Billboard, never smaller than uMinAngular on screen
                float scale = max(uSize, -finalPosition.z * uMinAngular);
                finalPosition.xy += position.xy * scale;

                gl_Position = projectionMatrix * finalPosition;

                vUv = uv;
                vOffset = id;
            }`,
			fragmentShader: `varying vec2 vUv;
            uniform float uTime;
            uniform float uFireFlyRadius;
            uniform vec3 uColor;
			uniform float opacity; // Controls overall transparency
            varying float vOffset;

            void main() {
                float distance = length(vUv - 0.5);
                float glow = smoothstep(0.50, uFireFlyRadius, distance) * 0.6;
                float disk = smoothstep(uFireFlyRadius, uFireFlyRadius - 0.04, distance);

                // Slow, uneven pulse so they don't blink in sync
                float flash = sin(uTime * (1.2 + fract(vOffset * 0.618) * 1.6) + vOffset * 1.7) * 0.5 + 0.5;
                flash = 0.25 + 0.75 * flash * flash;
                float alpha = clamp((glow + disk) * flash * opacity, 0.0, 1.0);

                vec3 finalColor = uColor * mix(1.5, 3.0, disk);

                gl_FragColor = vec4(finalColor, alpha);
            }`
		});
	}

	setOpacity(value: number) {
		this.uniforms.opacity.value = value; // Set the opacity uniform
	}

	/**
	 * Update time uniform for animation.
	 * @param {number} time - The time to update the uniform with.
	 */
	updateTime(time: number): void {
		this.uniforms.uTime.value = time;
	}

	/**
	 * Set the firefly color uniform.
	 * @param {Color} color - The color for the fireflies.
	 */
	setColor(color: Color): void {
		this.uniforms.uColor.value.copy(color);
	}

	/**
	 * Set the firefly radius uniform.
	 * @param {number} radius - The radius for fireflies.
	 */
	setFireFlyRadius(radius: number): void {
		this.uniforms.uFireFlyRadius.value = radius;
	}
}
