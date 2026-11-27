(function() {
    'use strict';

    /**
     * Translation Plane Gizmo Plugin v1.0.1
     * 
     * Provides Blender-style 2D plane handles for simultaneous multi-axis translation
     * in Blockbench. Features smart camera scaling, proper margins, and seamless
     * integration with Blockbench's transform system.
     * 
     * @author AnnJ
     * @version 1.0.1
     * @compatibility Blockbench v4.8.0+
     */

    const PLUGIN_ID = 'translation_plane_gizmo';

    function detectLanguage() {
        if (typeof Settings !== 'undefined' && Settings.language) {
            return Settings.language.startsWith('fr') ? 'fr' : 'en';
        }

        const docLang = document.documentElement.lang || navigator.language;
        if (docLang && docLang.startsWith('fr')) {
            return 'fr';
        }

        return 'en';
    }

    function t(key) {
        const lang = detectLanguage();
        return translations[lang][key] || translations.en[key] || key;
    }

    const translations = {
        en: {
            'plane_gizmo_toggle': 'Toggle Translation Plane Gizmo',
            'plane_gizmo_description': 'Enhanced 2D plane gizmo for simultaneous multi-axis translation',
            'plane_gizmo_plugin_description': 'Adds 2D plane gizmos for multi-axis translation'
        },
        fr: {
            'plane_gizmo_toggle': 'Basculer le Gizmo de Plan de Translation',
            'plane_gizmo_description': 'Gizmo de plan 2D amélioré pour la translation multi-axes simultanée',
            'plane_gizmo_plugin_description': 'Ajoute des gizmos de plan 2D pour la translation multi-axes'
        }
    };


    const PLANE_CONFIG = {
        baseOpacity: 0.6,
        hoverOpacity: 1,
        renderOrder: 99999,
        snapToGrid: true,
        gridSize: 1,
        enableUndo: true,
        planeSize: 0.15,
        hoverScale: 1.1,
        offsetDistance: 4
    };

    let planeHandles = [];
    let gizmoGroup = null;
    let isDragging = false;
    let currentDragPlane = null;
    let dragStartPoint = null;
    let dragAppliedDelta = null;
    let updateInterval = null;
    let selectionPollingInterval = null;
    let isGizmoEnabled = true;
    let menuAction = null;
    let lastHoveredPlane = null;
    let dragPreview = null;
    let dragPointerId = null;
    let pivotDrag = null;
    let initTimeout = null;
    let removeScaleHandle = null;

    /**
     * Check if the current model format supports parent space rotation
     * Java Block models don't support proper parent space, so we disable this feature for them
     */
    function supportsParentSpaceRotation() {
        if (typeof Format === 'undefined' || !Format || !Format.id) {
            return false;
        }
        
        if (Format.id === 'java_block') {
            return false;
        }
        
        return true;
    }

    function isEntityFormat() {
        if (typeof Format === 'undefined' || !Format || !Format.id) {
            return false;
        }
        
        return Format.id !== 'java_block';
    }

    function createSolidMaterial(color, opacity) {
        return new THREE.MeshBasicMaterial({
            color: color,
            transparent: true,
            opacity: opacity,
            side: THREE.DoubleSide,
            depthTest: false,
            depthWrite: false,
            alphaTest: 0.1,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1
        });
    }

    function getGizmoParent() {
        if (gizmoGroup) return gizmoGroup;

        gizmoGroup = new THREE.Group();
        gizmoGroup.name = 'PlaneGizmoGroup';
        gizmoGroup.renderOrder = PLANE_CONFIG.renderOrder;
        scene.add(gizmoGroup);
        return gizmoGroup;
    }

    function createPlaneHandles() {
        if (planeHandles.length) {
            return;
        }

        const handleSize = PLANE_CONFIG.planeSize;
        const planeGeometries = {
            XY: new THREE.PlaneGeometry(handleSize, handleSize),
            XZ: new THREE.PlaneGeometry(handleSize, handleSize),
            YZ: new THREE.PlaneGeometry(handleSize, handleSize)
        };

        const planes = [
            { 
                name: 'XY', 
                rotation: new THREE.Euler(0, 0, 0), 
                offset: new THREE.Vector3(PLANE_CONFIG.offsetDistance * 0.5, PLANE_CONFIG.offsetDistance * 0.5, 0) 
            },
            { 
                name: 'XZ', 
                rotation: new THREE.Euler(-Math.PI/2, 0, 0), 
                offset: new THREE.Vector3(PLANE_CONFIG.offsetDistance * 0.5, 0, PLANE_CONFIG.offsetDistance * 0.5) 
            },
            { 
                name: 'YZ', 
                rotation: new THREE.Euler(0, Math.PI/2, 0), 
                offset: new THREE.Vector3(0, PLANE_CONFIG.offsetDistance * 0.5, PLANE_CONFIG.offsetDistance * 0.5) 
            }
        ];

        const parent = getGizmoParent();

        planes.forEach(plane => {
            let material;

            if (plane.name === 'XY') {
                material = createSolidMaterial(0x0000ff, PLANE_CONFIG.baseOpacity);
            } else if (plane.name === 'XZ') {
                material = createSolidMaterial(0x00ff00, PLANE_CONFIG.baseOpacity);
            } else if (plane.name === 'YZ') {
                material = createSolidMaterial(0xff0000, PLANE_CONFIG.baseOpacity);
            }

            const mesh = new THREE.Mesh(planeGeometries[plane.name], material);
            mesh.rotation.copy(plane.rotation);
            mesh.renderOrder = PLANE_CONFIG.renderOrder;
            mesh.castShadow = false;
            mesh.receiveShadow = false;
            mesh.frustumCulled = false;
            mesh.scale.setScalar(1.0);
            mesh.userData = {
                planeName: plane.name,
                baseOpacity: PLANE_CONFIG.baseOpacity,
                baseScale: PLANE_CONFIG.planeSize,
                isPlaneGizmo: true,
                offset: plane.offset.clone(),
                originalRotation: plane.rotation.clone()
            };

            parent.add(mesh);
            mesh.visible = false;
            planeHandles.push(mesh);

        });

        parent.updateMatrixWorld(true);
        
        // Force canvas to recognize new objects and refresh raycasting system
        if (Canvas && Canvas.scene) {
            Canvas.scene.updateMatrixWorld(true);
        }
        
        // Ensure raycasting knows about the plane objects
        if (Canvas && Canvas.scene) {
            Canvas.scene.traverse((obj) => {
                if (obj.userData && obj.userData.isPlaneGizmo) {
                    // Ensure proper raycast method is available
                    if (!obj.raycast || typeof obj.raycast !== 'function') {
                        obj.raycast = THREE.Mesh.prototype.raycast;
                    }
                }
            });
        }
        
        // Force canvas update to register new objects
        if (Canvas && typeof Canvas.updateAll === 'function') {
            Canvas.updateAll();
        }
    }

    function getResizeDimensions(element) {
        const {old_size, oldVertices} = element.temp_data;
        if (!oldVertices) return old_size;
        const selection = Project.mesh_selection?.[element.uuid] || Project.spline_selection?.[element.uuid];
        const keys = selection?.vertices || Object.keys(oldVertices);
        const bounds = new THREE.Box3();
        const vertex = new THREE.Vector3();
        const rotation = new THREE.Quaternion().setFromEuler(Transformer.rotation_selection).invert();
        for (const key of keys) {
            bounds.expandByPoint(vertex.fromArray(oldVertices[key]).applyQuaternion(rotation));
        }
        return bounds.getSize(vertex).toArray();
    }

    function installScaleHandle() {
        const edit = typeof TransformerModule !== 'undefined' && TransformerModule.modules.edit;
        if (!edit || !THREE.TransformGizmoScale) return;
        const gizmo = Transformer.children.find(child => child instanceof THREE.TransformGizmoScale);
        const ring = gizmo?.handles.getObjectByName('E');
        if (!ring) return;

        // E is Blockbench's center resize handle. Use its drag, snapping and undo lifecycle.
        const geometry = new THREE.SphereGeometry(0.14, 20, 12);
        const material = new THREE.MeshBasicMaterial({
            color: 0xffc75a, transparent: true, depthTest: false, depthWrite: false
        });
        const handle = new THREE.Mesh(geometry, material);
        handle.renderOrder = ring.renderOrder + 1;
        handle.onBeforeRender = () => material.color.setHex(Transformer.axis === 'E' ? 0xffffff : 0xffc75a);
        ring.add(handle);

        const picker = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({visible: false}));
        picker.name = 'E';
        picker.raycast = function(raycaster, hits) {
            if (!isGizmoEnabled || !handle.visible || !ring.visible || !gizmo.visible) return;
            const first = hits.length;
            THREE.Mesh.prototype.raycast.call(this, raycaster, hits);
            // The dot renders over the axes, so its footprint takes priority at their intersection.
            for (let i = first; i < hits.length; i++) hits[i].distance = 0;
        };
        gizmo.pickers.add(picker);

        const updateVisibility = () => { handle.visible = !!Modes.edit; };
        updateVisibility();
        Blockbench.on('select_mode', updateVisibility);
        function hoverOnPress(event) {
            if (!handle.visible || !Transformer.visible || !gizmo.visible || event.button !== 0) return;
            const preview = getPreview(event);
            const ray = preview && getRaycaster(event, preview);
            if (ray && ray.intersectObject(picker).length) {
                preview.occupyTransformer();
                // Hover can call preventDefault. Keep the real press available for the native drag.
                Transformer.dispatchPointerHover(new MouseEvent('mousemove', {
                    clientX: event.clientX, clientY: event.clientY
                }));
            }
        }
        document.addEventListener('pointerdown', hoverOnPress, true);

        // Native resize adds a distance to each axis. Weight it by the starting dimensions
        // so every part gets the same percentage, including across repeated drag updates.
        const snapshots = new WeakMap();
        const originalMove = edit.onMove;
        function resizeProportionally(context) {
            if (!handle.visible || Toolbox.selected.id !== 'resize_tool' || context.axis !== 'e') {
                return originalMove.call(this, context);
            }
            const selection = [];
            let longest = 0;
            for (const element of Outliner.selected) {
                if (!element.getTypeBehavior('resizable')) continue;
                const baseline = element.temp_data.oldVertices || element.temp_data.old_size;
                if (!baseline) continue;
                let snapshot = snapshots.get(baseline);
                if (!snapshot) {
                    snapshot = {size: getResizeDimensions(element), inflate: element.inflate};
                    snapshots.set(baseline, snapshot);
                }
                selection.push([element, snapshot]);
                longest = Math.max(longest, ...snapshot.size.map(Math.abs));
            }
            if (!longest) return;
            const factor = Math.max(0, 1 + 2 * context.value / longest);
            for (const [element, {size, inflate}] of selection) {
                if (typeof inflate === 'number') element.inflate = inflate * factor;
                // Box and vertex resizing applies the given distance to both sides.
                const sides = element.temp_data.oldCenter || element.temp_data.oldVertices ? 2 : 1;
                size.forEach((length, axis) => {
                    element.resize(Math.abs(length) * (factor - 1) / sides, axis, false, null, true);
                });
            }
            Blockbench.setCursorTooltip(Math.round(factor * 100) + '%');
            updateSelection();
        }
        edit.onMove = resizeProportionally;

        return () => {
            if (edit.onMove === resizeProportionally) edit.onMove = originalMove;
            document.removeEventListener('pointerdown', hoverOnPress, true);
            Blockbench.removeListener('select_mode', updateVisibility);
            ring.remove(handle);
            gizmo.pickers.remove(picker);
            geometry.dispose();
            material.dispose();
            picker.material.dispose();
        };
    }

    function toggleGizmo() {
        isGizmoEnabled = !isGizmoEnabled;
        if (removeScaleHandle) removeScaleHandle();
        removeScaleHandle = isGizmoEnabled ? installScaleHandle() : null;
        updatePlaneHandles();

        if (menuAction && menuAction.update) {
            menuAction.update();
        }

        return isGizmoEnabled;
    }

    let cachedControlSize = null;
    let cachedIsTouch = null;
    let lastControlSizeCheck = 0;
    let lastTouchCheck = 0;

    function updatePlaneHandles() {
        if (planeHandles.length === 0) return;

        const now = Date.now();
        if (now - lastControlSizeCheck > 100) {
            cachedControlSize = safeGetControlSize();
            lastControlSizeCheck = now;
        }
        if (now - lastTouchCheck > 1000) {
            cachedIsTouch = safeIsTouch();
            lastTouchCheck = now;
        }

        const mode = Toolbox?.selected?.transformerMode;
        const isTranslate = mode === 'translate' || mode === 'move';

        const hasSelection = Outliner && Outliner.selected && Outliner.selected.length > 0;
        let validSelection = false;
        
        if (isEntityFormat()) {
            if (hasSelection) {
                validSelection = Outliner.selected.some(el => el);
            } else {
                const allGroups = Project && Project.groups ? Project.groups : [];
                const selectedGroups = allGroups.filter(g => g && g.selected);
                validSelection = selectedGroups.length > 0;
            }
        } else {
            if (hasSelection) {
                validSelection = Outliner.selected.some(el => el && (el.from || el.position));
            }
        }

        const show = isGizmoEnabled 
                         && Transformer && Transformer.visible
                         && Toolbox && Toolbox.selected
                         && isTranslate
                         && validSelection;

        let center = new THREE.Vector3();
        let hasValidSelection = false;

        if (show && Transformer) {
            if (Transformer.position) {
                center.copy(Transformer.position);
                hasValidSelection = true;
            } else if (isEntityFormat() && hasSelection && Outliner.selected.length > 0) {
                const firstSelected = Outliner.selected[0];
                if (firstSelected) {
                    if (firstSelected.origin && Array.isArray(firstSelected.origin) && firstSelected.origin.length >= 3) {
                        center.set(firstSelected.origin[0] || 0, firstSelected.origin[1] || 0, firstSelected.origin[2] || 0);
                        hasValidSelection = true;
                    } else if (firstSelected.position && Array.isArray(firstSelected.position) && firstSelected.position.length >= 3) {
                        center.set(firstSelected.position[0] || 0, firstSelected.position[1] || 0, firstSelected.position[2] || 0);
                        hasValidSelection = true;
                    } else {
                        center.set(0, 0, 0);
                        hasValidSelection = true;
                    }
                }
            }
        }

        let cameraScale = 1.0;
        if (hasValidSelection && Preview && Preview.selected && typeof Preview.selected.calculateControlScale === 'function') {
            cameraScale = Preview.selected.calculateControlScale(center);
        }

        const scaledOffsetMultiplier = cameraScale * 1.5;
        const baseScaleMultiplier = cameraScale * cachedControlSize * 0.74;
        const touchMultiplier = cachedIsTouch ? 1.5 : 1.0;

        planeHandles.forEach(handle => {
            // During dragging, only show the current drag plane
            if (isDragging && currentDragPlane) {
                handle.visible = (handle === currentDragPlane) && show;
            } else {
                handle.visible = show;
            }
            if (!show) return;

            if (hasValidSelection) {
                const offset = handle.userData.offset;
                handle.position.copy(offset).multiplyScalar(scaledOffsetMultiplier);
                if (Toolbox.selected.id === 'pivot_tool') {
                    handle.position.applyQuaternion(Transformer.quaternion);
                }
                handle.position.add(center);

                let isParentSpace = false;
                let parentRotation = null;
                if (supportsParentSpaceRotation() && Transformer && typeof Transformer.getTransformSpace === 'function') {
                    const space = Transformer.getTransformSpace();
                    if (typeof space === 'object' && space !== null) {
                        isParentSpace = true;
                        if (space.rotation) {
                            const rot = space.rotation;
                            if (Array.isArray(rot) && rot.length >= 3) {
                                parentRotation = new THREE.Euler(
                                    THREE.MathUtils.degToRad(rot[0]),
                                    THREE.MathUtils.degToRad(rot[1]),
                                    THREE.MathUtils.degToRad(rot[2]),
                                    'XYZ'
                                );
                            }
                        }
                    }
                }
                
                if (!parentRotation && isParentSpace && Transformer.rotation) {
                    parentRotation = Transformer.rotation;
                }
                
                if (Toolbox.selected.id === 'pivot_tool') {
                    handle.quaternion.setFromEuler(handle.userData.originalRotation).premultiply(Transformer.quaternion);
                } else if (isParentSpace && parentRotation) {
                    const baseRotation = handle.userData.originalRotation || new THREE.Euler(0, 0, 0);
                    const parentQuat = new THREE.Quaternion().setFromEuler(parentRotation);
                    const baseQuat = new THREE.Quaternion().setFromEuler(baseRotation);
                    const finalQuat = parentQuat.clone().multiply(baseQuat);
                    handle.rotation.setFromQuaternion(finalQuat);
                } else {
                    handle.rotation.copy(handle.userData.originalRotation || new THREE.Euler(0, 0, 0));
                }
            } else {
                handle.position.set(0, 0, 0);
                handle.visible = false;
            }

            let dynamicScale = 1.0;

            if (hasValidSelection) {
                dynamicScale = baseScaleMultiplier * touchMultiplier;
                dynamicScale = THREE.MathUtils.clamp(dynamicScale, 0.8, 1000.0);
            }
            handle.userData.baseScale = dynamicScale;

            if (!handle.userData.isHovered) {
                handle.scale.setScalar(handle.userData.baseScale);
                handle.material.opacity = handle.userData.baseOpacity;
            }
        });   
    }

    function getRaycaster(event, preview) {
        const rect = preview.canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return null;
        const raycaster = new THREE.Raycaster();
        const mouse = new THREE.Vector2(
            ((event.clientX - rect.left) / rect.width) * 2 - 1,
            -((event.clientY - rect.top) / rect.height) * 2 + 1
        );

        raycaster.setFromCamera(mouse, preview.camera);
        return raycaster;
    }

    function getPreview(event) {
        return Preview.all.find(preview => preview.canvas === event.target);
    }

    function pickVisiblePlane(event, preview) {
        if (!preview || !isGizmoEnabled || !Transformer.visible || !planeHandles.length) return null;
        const mode = Toolbox.selected?.transformerMode;
        if (mode !== 'translate' && mode !== 'move') return null;
        const ray = getRaycaster(event, preview);
        if (!ray) return null;
        return ray.intersectObjects(planeHandles.filter(handle => handle.visible), false)[0];
    }

    let hoverUpdateRequestId = null;

    function updateHoverState(event) {
        if (!planeHandles.length || isDragging) return;

        if (hoverUpdateRequestId) {
            cancelAnimationFrame(hoverUpdateRequestId);
        }
        hoverUpdateRequestId = requestAnimationFrame(() => {
            performHoverUpdate(event);
            hoverUpdateRequestId = null;
        });
    }

    function performHoverUpdate(event) {
        const hoveredPlane = pickVisiblePlane(event, getPreview(event))?.object || null;
        if (hoveredPlane !== lastHoveredPlane) {
            if (lastHoveredPlane) {
                resetPlaneHover(lastHoveredPlane);
            }

            if (hoveredPlane) {
                setPlaneHover(hoveredPlane);
            }

            lastHoveredPlane = hoveredPlane;
        }
    }

    function resetPlaneHover(plane) {
        if (!plane) return;

        plane.userData.isHovered = false;
        if (plane.material) {
            plane.material.opacity = plane.userData.baseOpacity;
            plane.material.needsUpdate = true;
            plane.scale.setScalar(plane.userData.baseScale || 1.0);
        }
    }

    function setPlaneHover(plane) {
        if (!plane) return;

        plane.userData.isHovered = true;
        if (plane.material) {
            plane.material.opacity = PLANE_CONFIG.hoverOpacity;
            plane.material.needsUpdate = true;
            plane.scale.setScalar((plane.userData.baseScale || 1.0) * PLANE_CONFIG.hoverScale);
        }
    }

    function onMouseMove(event) {
        if (!isDragging && getPreview(event)) {
            updateHoverState(event);
        }
    }

    function startPivotDrag(handle) {
        const selection = Format.bone_rig && Group.first_selected ? Group.multi_selected : Outliner.selected;
        const targets = selection.filter(node => node.mesh?.parent && typeof node.transferOrigin === 'function');
        if (!targets.length) return null;

        // Moving a bone pivot can compensate its children's coordinates. Undo must cover them too.
        const affected = new Set(targets);
        for (const node of targets) node.forEachChild?.(child => affected.add(child));
        return {
            targets,
            elements: [...affected].filter(node => !(node instanceof Group)),
            groups: [...affected].filter(node => node instanceof Group),
            start: Transformer.getWorldPosition(new THREE.Vector3()),
            planeRotation: handle.getWorldQuaternion(new THREE.Quaternion()),
            edited: false
        };
    }

    function movePivots(worldDelta, snap) {
        const {targets, elements, groups, start, planeRotation} = pivotDrag;
        const delta = worldDelta.applyQuaternion(planeRotation.clone().invert());
        delta.z = 0;
        if (snap) delta.divideScalar(PLANE_CONFIG.gridSize).round().multiplyScalar(PLANE_CONFIG.gridSize);
        if (delta.equals(dragAppliedDelta)) return;
        dragAppliedDelta.copy(delta);
        if (!pivotDrag.edited && PLANE_CONFIG.enableUndo) Undo.initEdit({elements, groups});
        pivotDrag.edited = true;

        const destination = delta.applyQuaternion(planeRotation).add(start);
        for (const node of targets) {
            const parent = node.mesh.parent;
            const current = parent.worldToLocal(node.mesh.getWorldPosition(new THREE.Vector3()));
            const offset = parent.worldToLocal(destination.clone()).sub(current);
            const origin = new THREE.Vector3().fromArray(node.origin).add(offset);
            node.transferOrigin(origin.toArray());
        }
        Canvas.updateView({
            elements, element_aspects: {geometry: true, transform: true},
            groups, group_aspects: {transform: true}, selection: true
        });
        if (Modes.animate) Animator.preview();
        Transformer.updateSelection();
    }

    function onMouseDown(event) {
        if (event.button !== 0 || event.pointerType === 'touch' || isDragging) return;
        const preview = getPreview(event);
        const hit = pickVisiblePlane(event, preview);
        if (!hit) return;
        if (Toolbox.selected.id === 'pivot_tool') {
            pivotDrag = startPivotDrag(hit.object);
            if (!pivotDrag) return;
        }

        // Blockbench selects the model on canvas pointerdown. Claim only a handle hit
        // during capture, before the selection or the native transform can change.
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();

        Preview.selected = preview;
        dragPreview = preview;
        dragPointerId = event.pointerId;
        preview.canvas.setPointerCapture(dragPointerId);

        isDragging = true;
        currentDragPlane = hit.object;
        dragStartPoint = hit.point.clone();
        dragAppliedDelta = new THREE.Vector3(0, 0, 0);

        if (!pivotDrag && PLANE_CONFIG.enableUndo && Undo && Undo.initEdit) {
            const undoable = (Outliner.selected || []).filter(el => typeof el.getUndoCopy === 'function');
            Undo.initEdit({
                elements: undoable,
                selection: true,
                outliner: true
            });
        }
    }

    function onMouseMoveDrag(event) {
        if (!isDragging || event.pointerId !== dragPointerId) return;
        event.stopPropagation();

        const ray = getRaycaster(event, dragPreview);
        if (!ray) return;
        const planeName = currentDragPlane.userData.planeName;
        const plane = new THREE.Plane();

        const localNormal = new THREE.Vector3(0, 0, 1);
        const worldNormal = localNormal.clone().applyQuaternion(
            currentDragPlane.getWorldQuaternion(new THREE.Quaternion())
        );
        plane.setFromNormalAndCoplanarPoint(worldNormal, dragStartPoint);

        const intersectPoint = new THREE.Vector3();
        if (!ray.ray.intersectPlane(plane, intersectPoint)) return;

        const worldDelta = intersectPoint.clone().sub(dragStartPoint);
        const snapping = PLANE_CONFIG.snapToGrid !== (event.shiftKey === true);
        if (pivotDrag) {
            movePivots(worldDelta, snapping);
            return;
        }

        let isParentSpace = false;
        let parentRotation = null;
        if (supportsParentSpaceRotation() && Transformer && typeof Transformer.getTransformSpace === 'function') {
            const space = Transformer.getTransformSpace();
            if (typeof space === 'object' && space !== null) {
                isParentSpace = true;
                if (space.rotation) {
                    const rot = space.rotation;
                    if (Array.isArray(rot) && rot.length >= 3) {
                        parentRotation = new THREE.Euler(
                            THREE.MathUtils.degToRad(rot[0]),
                            THREE.MathUtils.degToRad(rot[1]),
                            THREE.MathUtils.degToRad(rot[2]),
                            'XYZ'
                        );
                    }
                }
            }
        }
        
        if (!parentRotation && isParentSpace && Transformer && Transformer.rotation) {
            parentRotation = Transformer.rotation;
        }
        
        let parentXAxis = new THREE.Vector3(1, 0, 0);
        let parentYAxis = new THREE.Vector3(0, 1, 0);
        let parentZAxis = new THREE.Vector3(0, 0, 1);
        
        if (isParentSpace && parentRotation) {
            const parentQuaternion = new THREE.Quaternion().setFromEuler(parentRotation);
            parentXAxis.applyQuaternion(parentQuaternion);
            parentYAxis.applyQuaternion(parentQuaternion);
            parentZAxis.applyQuaternion(parentQuaternion);
        }

        let desired = new THREE.Vector3();
        if (planeName === 'XY') {
            desired.x = worldDelta.dot(parentXAxis);
            desired.y = worldDelta.dot(parentYAxis);
            desired.z = 0;
        } else if (planeName === 'XZ') {
            desired.x = worldDelta.dot(parentXAxis);
            desired.y = 0;
            desired.z = worldDelta.dot(parentZAxis);
        } else if (planeName === 'YZ') {
            desired.x = 0;
            desired.y = worldDelta.dot(parentYAxis);
            desired.z = worldDelta.dot(parentZAxis);
        }

        if (snapping) {
            const g = PLANE_CONFIG.gridSize;
            desired.x = Math.round(desired.x / g) * g;
            desired.y = Math.round(desired.y / g) * g;
            desired.z = Math.round(desired.z / g) * g;
        }

        const inc = desired.clone().sub(dragAppliedDelta || new THREE.Vector3());
        dragAppliedDelta.add(inc);
        if (inc.x) moveElementsInSpace(inc.x, 0);
        if (inc.y) moveElementsInSpace(inc.y, 1);
        if (inc.z) moveElementsInSpace(inc.z, 2);

        if (Transformer && Transformer.update) Transformer.update();
        if (Canvas && Canvas.updatePositions) Canvas.updatePositions();
        if (Canvas && Canvas.updateView) {
            Canvas.updateView({
                elements: Outliner.selected,
                element_aspects: { transform: true, geometry: true }
            });
        }
    }

    function onMouseUp(event) {
        if (!isDragging || (event && event.pointerId !== dragPointerId)) return;
        event?.stopPropagation();

        if (PLANE_CONFIG.enableUndo && Undo && Undo.finishEdit && (!pivotDrag || pivotDrag.edited)) {
            Undo.finishEdit(pivotDrag ? 'Move pivot' : 'Plane Translation');
        }

        isDragging = false;
        pivotDrag = null;
        currentDragPlane = null;
        dragStartPoint = null;
        dragAppliedDelta = null;

        if (dragPreview.canvas.hasPointerCapture(dragPointerId)) {
            dragPreview.canvas.releasePointerCapture(dragPointerId);
        }
        dragPreview = null;
        dragPointerId = null;

        if (Canvas && Canvas.updateView) {
                Canvas.updateView({
                    elements: Outliner.selected,
                element_aspects: { geometry: true, transform: true },
                    selection: true
                });
            }

        if (Transformer && Transformer.update) {
            Transformer.update();
        }
    }

    function addMouseEvents() {
        document.addEventListener('pointerdown', onMouseDown, true);
        document.addEventListener('pointermove', onMouseMoveDrag, true);
        document.addEventListener('pointerup', onMouseUp, true);
        document.addEventListener('pointercancel', onMouseUp, true);
        document.addEventListener('lostpointercapture', onMouseUp, true);
        document.addEventListener('pointermove', onMouseMove);
        document.addEventListener('pointerout', onMouseLeave);
    }

    function onMouseLeave(event) {
        if (!getPreview(event)) return;
        cancelAnimationFrame(hoverUpdateRequestId);
        hoverUpdateRequestId = null;
        if (lastHoveredPlane) {
            resetPlaneHover(lastHoveredPlane);
            lastHoveredPlane = null;
        }
    }

    function removeMouseEvents() {
        document.removeEventListener('pointerdown', onMouseDown, true);
        document.removeEventListener('pointermove', onMouseMoveDrag, true);
        document.removeEventListener('pointerup', onMouseUp, true);
        document.removeEventListener('pointercancel', onMouseUp, true);
        document.removeEventListener('lostpointercapture', onMouseUp, true);
        document.removeEventListener('pointermove', onMouseMove);
        document.removeEventListener('pointerout', onMouseLeave);
    }

    function removePlaneHandles() {
        planeHandles.forEach(h => {
            if (h.parent) h.parent.remove(h);
            if (h.material) h.material.dispose();
            if (h.geometry) h.geometry.dispose();
        });
        planeHandles = [];
    }

    function safeGetControlSize() {
        return (settings && settings.control_size && settings.control_size.value) || 1.0;
    }

    function safeIsTouch() {
        return (Blockbench && typeof Blockbench.isTouch === 'boolean') ? Blockbench.isTouch : false;
    }


    function getLocalizedActionName() {
        return t('plane_gizmo_toggle');
    }

    function getLocalizedPluginDescription() {
        return t('plane_gizmo_description');
    }

    function createToolbarButton() {
        const actionName = getLocalizedActionName();

        if (typeof Action !== 'undefined') {
            menuAction = new Action('plane_gizmo_toggle', {
                name: actionName,
                description: t('plane_gizmo_description'),
                icon: 'view_in_ar',
                click: () => {
                    toggleGizmo();
                },
                condition: {
                    modes: ['edit']
                }
            });

            if (MenuBar && typeof MenuBar.addAction === 'function') {
                MenuBar.addAction(menuAction, 'toolbar');
            }
        }
    }


    Plugin.register(PLUGIN_ID, {
        title: 'Translation Plane Gizmo',
        author: 'AnnJ',
        description: getLocalizedPluginDescription(),
        icon: 'control_camera',
        version: '1.0.1',
        min_version: '4.8.0',
        variant: 'both',
        tags: ['Gizmo', 'Translation', 'Tools'],
        contributes: {
            actions: [
                {
                    id: 'plane_gizmo_toggle',
                    name: 'Toggle Translation Plane Gizmo',
                    description: 'Enable/disable the translation plane gizmo for multi-axis movement',
                    icon: 'view_in_ar'
                }
            ],
            tools: [
                {
                    id: 'translation_plane_gizmo',
                    name: 'Translation Plane Gizmo',
                    description: '2D plane handles for multi-axis translation (XY=Blue, XZ=Green, YZ=Red)',
                    icon: 'control_camera'
                }
            ]
        },

        onload() {
            // Defer gizmo creation to ensure canvas is fully ready
            initTimeout = setTimeout(() => {
                if (isGizmoEnabled && !removeScaleHandle) removeScaleHandle = installScaleHandle();
                createPlaneHandles();
                addMouseEvents();
                
                // Force another update after initialization to ensure raycasting is ready
                if (Canvas && typeof Canvas.updateAll === 'function') {
                    Canvas.updateAll();
                }
            }, 100);
            
            createToolbarButton();


            updateInterval = setInterval(() => {
                if (Transformer && Transformer.visible) {
                    updatePlaneHandles();
                }
            }, 16);

            let lastSelectionLength = Outliner.selected ? Outliner.selected.length : 0;

            selectionPollingInterval = setInterval(() => {
                const currentLength = Outliner.selected ? Outliner.selected.length : 0;
                if (currentLength !== lastSelectionLength) {
                    lastSelectionLength = currentLength;
                    if (isGizmoEnabled) {
                        updatePlaneHandles();
                    }
                }
            }, 50);

        },

        onunload() {
            if (hoverUpdateRequestId) {
                cancelAnimationFrame(hoverUpdateRequestId);
                hoverUpdateRequestId = null;
            }

            clearTimeout(initTimeout);
            if (removeScaleHandle) removeScaleHandle();
            removeScaleHandle = null;
            onMouseUp();
            removeMouseEvents();

            if (updateInterval) {
                clearInterval(updateInterval);
                updateInterval = null;
            }

            if (selectionPollingInterval) {
                clearInterval(selectionPollingInterval);
                selectionPollingInterval = null;
            }

            removePlaneHandles();

            if (gizmoGroup && scene) {
                scene.remove(gizmoGroup);
            }

            if (menuAction && MenuBar && typeof MenuBar.removeAction === 'function') {
                MenuBar.removeAction('plane_gizmo_toggle', 'toolbar');
                MenuBar.removeAction('plane_gizmo_toggle', 'view');
                MenuBar.removeAction('plane_gizmo_toggle', 'edit');
                menuAction = null;
            }

            gizmoGroup = null;
            lastHoveredPlane = null;

        }
    });
})()
