import { AdditiveBlending, Bone, BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Object3D, PointLight, Points, PointsMaterial, Quaternion, Scene, SpotLight, Vector3 } from "three";
import { getGlowTexture } from "../atmosphere/Glow";
import { GLTFLoader } from "three/examples/jsm/Addons.js";
import { Walker } from "../Walker";
import { applyTransforms } from "../utils/utils";


const lanternSettings = {
            category: 'Accessories',
            bone: 'handR',
            name: 'Lantern',
            url: '/assets/lantern.glb',
            imageUrl: '',
            scale: 1,
            positionNudge: { x: 0, y: -0.1, z: 0 },
            rotationNudge: { x: 0, y: 0, z: Math.PI },
            index:0
        }


export class HandheldLantern {
    static GLTFLoader = new GLTFLoader()
    static root:InstancedMesh<BufferGeometry,MeshStandardMaterial> // Cache the loaded objects
    /** One point per lantern: a warm halo for every walker in a single draw call */
    static glow: Points<BufferGeometry, PointsMaterial> | null = null
    static glowOffset = new Vector3()
    static _glowPosition = new Vector3()
    instanceIndex = 0
    /** Put away (sitting by the campfire): drawn at zero scale, no halo */
    hidden = false
    static _hiddenMatrix = new Matrix4().makeScale(0, 0, 0)
    position:Vector3 = new Vector3(0, 0, 0)
    rotation:Vector3 = new Vector3(0, 0, 0)

    wearableData:typeof lanternSettings
    constructor(public scene:Scene,public walker:Walker){


        this.wearableData = lanternSettings 

        if(!HandheldLantern.root){
            // Load a root object and then generate instance of it
            HandheldLantern.GLTFLoader.loadAsync(this.wearableData.url).then((gltf) => {
                const group = gltf.scene
                let mesh:Mesh=null!
                    group.traverse((child) => {
                    if ((child as Mesh).isMesh) {
                        mesh = child as Mesh
                    }
                })
                if(!mesh){
                    throw new Error(`Lantern has no mesh`)
                }
                mesh.removeFromParent()
                mesh.scale.set(this.wearableData.scale, this.wearableData.scale, this.wearableData.scale)
                mesh.position.add(this.positionNudge)
                mesh.rotation.x += this.rotationNudge.x
                mesh.rotation.y += this.rotationNudge.y
                mesh.rotation.z += this.rotationNudge.z
                applyTransforms(mesh)
                mesh.geometry.computeBoundingBox()
                mesh.geometry.boundingBox!.getCenter(HandheldLantern.glowOffset)
                HandheldLantern.createGlow(this.scene)

                const instancedMesh = new InstancedMesh(mesh.geometry, mesh.material, 1000)
                instancedMesh.frustumCulled = false
                instancedMesh.instanceMatrix.setUsage( DynamicDrawUsage )
                instancedMesh.frustumCulled = false
                HandheldLantern.root = instancedMesh as any
                instancedMesh.visible = false
                this.scene.add(instancedMesh)
                // set local:
                this.instanceIndex = 0
                instancedMesh.count = 1
                
                HandheldLantern.updateInstanceMap(this.instanceIndex, this)
                this.root.instanceMatrix.needsUpdate = true
                this.updateRotPosition()
                
            })
        }else{
            this.createInstance()
        }
        this.targetBone?.add(this._tmpObject)
    }

    get root(){
        return HandheldLantern.root
    }

    get targetBone(){
        const boneName = this.wearableData.bone
        const bone = this.walker.getBone(boneName)
        if(!bone){
            throw new Error(`HandheldLantern: has no bone ${boneName}`)
        }
        return bone
    }

    static createGlow(scene: Scene){
        if (this.glow) return
        const geometry = new BufferGeometry()
        const positions = new BufferAttribute(new Float32Array(1000 * 3), 3)
        positions.setUsage(DynamicDrawUsage)
        geometry.setAttribute('position', positions)
        geometry.setDrawRange(0, 0)
        const material = new PointsMaterial({
            map: getGlowTexture(),
            color: new Color('#ffb35c'),
            size: 0.22,
            sizeAttenuation: true,
            transparent: true,
            depthWrite: false,
            blending: AdditiveBlending,
            fog: false,
            opacity: 0
        })
        this.glow = new Points(geometry, material)
        this.glow.name = 'lantern_glow'
        this.glow.frustumCulled = false
        this.glow.renderOrder = 2
        this.glow.visible = false
        scene.add(this.glow)
    }

    static isVisible(){
        return this.root.visible
    }

    static setVisible(val:boolean){
        if(this.root){
            this.root.visible = val
        }
    }

    static turnOn(){
        if(this.root){
            this.root.material.emissiveIntensity = 3
            this.root.material.emissive = new Color(1, 0.5, 0)
        }
    }

    static turnOff(){
        if(this.root){
            this.root.material.emissiveIntensity = 0
        }
    }

    get positionNudge(){
        const nudge = this.wearableData.positionNudge
        return new Vector3(nudge.x, nudge.y, nudge.z)
    }
    
    get rotationNudge(){
        const nudge = 'rotationNudge' in this.wearableData && this.wearableData.rotationNudge
        return nudge?new Vector3(nudge.x, nudge.y, nudge.z) : new Vector3(0, 0, 0)
    }
    static updateInstanceMap(instanceNumber:number, instance:HandheldLantern){
        if(!HandheldLantern.root.userData){
            HandheldLantern.root.userData = {}
        }
        HandheldLantern.root.userData[instanceNumber] = instance
    }
    
    static dispose (waerableHat:HandheldLantern){
        const root = HandheldLantern.root
        // Model not loaded yet, or this lantern was never registered
        if (!root || root.userData[waerableHat.instanceIndex] !== waerableHat) return

        /**
         * When a hat is removed, the count will be going down
         * This means the instance index of the rest of the hats NEEDS to be updated
         */

        const indexToReplace = waerableHat.instanceIndex // get current index, for example 4
        const instanceAtLastIndex = root.userData[root.count - 1] as HandheldLantern // get the last index, for example 5

        // Remove the instance from the instance map
        if (root.userData[indexToReplace]) {
            if(waerableHat._tmpObject){
                waerableHat.targetBone?.remove(waerableHat._tmpObject)
            }
            delete root.userData[indexToReplace]
        }


        // If the last instance is the same as the one we are removing, we can just remove it
        // for example if we are removing index 4 and the last index is also 4
        if(instanceAtLastIndex.instanceIndex == indexToReplace){
            // do nothing
            console.log('removing last instance')
            root.count--
            return
        }

        // move the last instance to the current index
        // for example if we are removing index 4 and the last index is 5, content at 5 will be moved to 4
        root.userData[indexToReplace] = instanceAtLastIndex
        instanceAtLastIndex.instanceIndex = indexToReplace
        // remove the content at the last index since we moved it to the current index
        delete root.userData[root.count]
        root.count--

        instanceAtLastIndex.updateRotPosition()
    }
    
    private createInstance(){
        const root = HandheldLantern.root
        if(!root){
            throw new Error(`HandheldLantern: is not loaded yet`)
        }

        this.instanceIndex = root.count
        root.count++
        HandheldLantern.updateInstanceMap( this.instanceIndex, this)
        this.root.instanceMatrix.needsUpdate = true

        this.updateRotPosition()
    }

    _boneWorldMatrix:Matrix4 = new Matrix4()
    instanceMatrix:Matrix4 = new Matrix4()
    _tmpObject: Object3D = new Object3D()
    /**
     * @param matricesUpToDate true when the scene's world matrices were just
     * updated (main loop), which skips recomputing the whole bone chain
     */
    updateRotPosition(matricesUpToDate = false){
        const bone = this.targetBone!
        if (!matricesUpToDate) bone.updateWorldMatrix(true, true)
        const localMatrix = bone!.matrix
        this.instanceMatrix.copy(localMatrix)
        this.instanceMatrix.decompose( this._tmpObject.position, this._tmpObject.quaternion, this._tmpObject.scale )

        this._tmpObject.updateMatrixWorld()

        this.root.setMatrixAt(this.instanceIndex, this.hidden || this.walker.concealed ? HandheldLantern._hiddenMatrix : this._tmpObject.matrixWorld)

        const glow = HandheldLantern.glow
        if (glow) {
            const p = HandheldLantern._glowPosition.copy(HandheldLantern.glowOffset).applyMatrix4(this._tmpObject.matrixWorld)
            // Far below the island, out of sight
            if (this.hidden || this.walker.concealed) p.set(0, -1000, 0)
            const attribute = glow.geometry.getAttribute('position') as BufferAttribute
            attribute.setXYZ(this.instanceIndex, p.x, p.y, p.z)
            attribute.needsUpdate = true
            glow.geometry.setDrawRange(0, this.root.count)
        }
    }

    /** Lanterns come out at night, and by day in fog or heavy rain */
    get isNight(){
        return this.walker.world.dayNightCycle.lampsOn
    }

    update(matricesUpToDate = false){
        if(this.root){
            this.updateRotPosition(matricesUpToDate)
            this.root.instanceMatrix.needsUpdate = true

            const glow = HandheldLantern.glow
            if (glow) {
                const night = this.walker.world.dayNightCycle.lampFactor
                glow.material.opacity = 0.85 * night
                glow.visible = this.isNight && night > 0.05
            }

            // Handle light on nighttime
            if(this.isNight && !HandheldLantern.isVisible()){
                HandheldLantern.setVisible(true)
                HandheldLantern.turnOn()
            }else if (!this.isNight){
                HandheldLantern.turnOff()
                HandheldLantern.setVisible(false)
            }
        }
    }
}