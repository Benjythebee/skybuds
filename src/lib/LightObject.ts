import { Box3, BufferGeometry, Color, Mesh, MeshStandardMaterial, SpotLight, Vector3 } from "three";
import { World } from "./World";
import { MeanRevertingValue } from  "./utils/MeanRevertingValue";
import { quality } from "./quality";
import { Glow } from "./atmosphere/Glow";

/**
 * An emissive island prop (lantern, campfire, lighthouse) that lights up at night.
 *
 * Each one gets:
 * - a warm additive glow sprite (always, cheap on every device);
 * - a small spot light pooling light on the ground (medium/high tiers only).
 *   It never casts shadows: one shadow map per light per frame was the main
 *   cost of the scene.
 */
export class LightObject {
    light:SpotLight = null!
    glow: Glow | null = null
    private phase = Math.random() * 100
    constructor(public world:World,public mesh: Mesh<BufferGeometry,MeshStandardMaterial>){
        if(mesh.material.emissiveMap){
            mesh.material.emissive = new Color(1, 0.5, 0);
            this.light = new SpotLight(new Color(1, 0.55, 0.15), this.baseLightIntensity, 3, Math.PI / 4, 0.5, 2);
            this.light.position.copy(mesh.position)
            this.light.position.y += 1
            this.light.target = mesh
            this.light.castShadow = false;
            if (quality.localLights) {
                this.world.island.add(this.light)
            }
            this.mesh.material.emissiveIntensity = this.baseEmissiveIntensity

            // Halo near the top of the prop (where the flame / bulb is)
            const box = new Box3().setFromObject(mesh)
            const center = box.getCenter(new Vector3())
            this.glow = new Glow('#ffb35c', 0.55, 0.85)
            this.glow.sprite.position.set(center.x, box.max.y - Math.min(0.08, (box.max.y - box.min.y) * 0.2), center.z)
            this.world.scene.add(this.glow.sprite)
        }
    }

    active:boolean = true
    /** Constant lights stay a little lit during the day (campfire) */
    isConstant:boolean = false
    isFlickering:boolean = true
    /** Multiplier for the real light (bigger lights for bigger props) */
    lightStrength = 1

    setLightColor(color:Color){
        this.light.color = color
    }

    setGlow(color: Color | string, scale: number, opacity = 0.85) {
        if (!this.glow) return
        this.glow.sprite.material.color = new Color(color)
        this.glow.baseScale = scale
        this.glow.baseOpacity = opacity
    }

    setLight(spotLight:SpotLight){
        // Remove the old light from the scene
        if(this.light) {
            this.world.island.remove(this.light)
        }

        this.light = spotLight
        this.light.target = this.mesh
        this.light.castShadow = false;
        if (quality.localLights) {
            this.world.island.add(this.light)
        }
    }

    get worldTime(){
        return this.world.dayNightCycle.getTimeOfDay()
    }


    baseLightIntensity = 0.9
    baseEmissiveIntensity = 0.9
    bonusFlicker = new MeanRevertingValue(0.08)

    /**
     * 0..1 how "on" the light is: off in daylight, fully on at night.
     * Constant lights (campfire) keep burning during the day.
     */
    computeLevel(){
        // Lamps also come on by day in fog / heavy rain
        const night = this.world.dayNightCycle.lampFactor
        if (!this.active) return 0
        return this.isConstant ? 0.3 + 0.7 * night : night
    }

    update= (delta = 1/60)=>{
        const level = this.computeLevel()
        this.phase += delta

        let flicker = 0
        if(this.isFlickering && level > 0.02) {
            // Layered sines feel like a flame; the mean-reverting value adds occasional gusts
            const t = this.phase
            flicker = (Math.sin(t * 7.3) * 0.5 + Math.sin(t * 13.7 + 1.3) * 0.3 + Math.sin(t * 23.1 + 2.1) * 0.2) * 0.12
            this.bonusFlicker.update(delta * 60)
            flicker += this.bonusFlicker.getValue() * 0.25
            if(Math.random() < delta * 0.3) {
                this.bonusFlicker.randomize()
            }
        }

        const intensity = Math.max(0, level * (1 + flicker))
        this.light.intensity = intensity * this.baseLightIntensity * 2.2 * this.lightStrength
        this.mesh.material.emissiveIntensity = 0.15 + intensity * this.baseEmissiveIntensity * 1.6
        this.glow?.setStrength(intensity)
    }

}
