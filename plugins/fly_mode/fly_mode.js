/** @typedef { import("three") } */
(() => {
	'use strict'
	const { Vector3, Euler, NormalY} = THREE;

	let is_active = false;
	/** @type {(() => void)[]} */
	const disposers = [];

	/**
	 * @template {{delete: () => void}} TDeletable
	 * @param {TDeletable} deletable
	 * @returns {TDeletable}
	 */
	const deleteOnUnload = deletable => {
		disposers.push(() => deletable.delete());
		return deletable;
	};

	BBPlugin.register("fly_mode", {
		title: "Fly Mode",
		icon: "sports_esports",
		author: "nklbdev",
		description: "Adds a FPS-fly viewport navigation mode",
		version: "1.0.0",
		min_version: "5.0.0",
		variant: "both",
		onload() {
			const MAX_PITCH_ANGLE = Math.PI * 0.5 * 0.99;

			const pressed_keys_codes = new Set();
			const captured_until_keyup = new Set();
			let captured_target_distance = 0.0;
			let runtime_speed_multiplier = 1.0;
			let speed_iteration = 0;

			const temp_movement = new Vector3();
			const temp_camera_euler = new Euler();

			const navigation_keybinds = [];
			const addKeybindItem = (id_suffix, icon, key, label = id_suffix.charAt(0).toUpperCase() + id_suffix.slice(1)) => {
				const keybind = deleteOnUnload(new KeybindItem("fly_mode_move_" + id_suffix, {
					name: "Fly Mode: Move " + label,
					icon, category: "navigate", keybind: new Keybind({ key, ctrl: null })}));
				navigation_keybinds.push(keybind);
				return keybind;
			}

			const move_forward  = addKeybindItem("forward",  "arrow_upward",   "W");
			const move_backward = addKeybindItem("backward", "arrow_downward", "S");
			const move_left     = addKeybindItem("left",     "arrow_back",     "A");
			const move_right    = addKeybindItem("right",    "arrow_forward",  "D");
			const move_down     = addKeybindItem("world_down", "expand_more", "Q", "Down");
			const move_up       = addKeybindItem("world_up",   "expand_less", "E", "Up");
			const move_faster   = addKeybindItem("faster",   "expand_less",    17 );
			const move_slower   = addKeybindItem("slower",   "expand_less",    18 );

			const addSetting = (id_suffix, name_suffix, description, type, value, min, max) =>
				deleteOnUnload(new Setting("fly_mode_" + id_suffix, {
				name: "Fly Mode: " + name_suffix, description, category: "preview",
				type, value, min, max}));

			const base_speed = addSetting(
				"base_speed", "Base Speed",
				"Movement speed in units per second", "number", 50, 1, 500);
			const move_faster_multiplier = addSetting(
				"move_faster_multiplier", "Move Faster Multiplier",
				"Speed multiplier when holding the Faster key", "number", 2, 1, 10);
			const move_slower_multiplier = addSetting(
				"move_slower_multiplier", "Move Slower Multiplier",
				"Speed multiplier when holding the Slower key", "number", 0.5, 0.1, 1);
			const speed_wheel_step = addSetting(
				"speed_wheel_step", "Speed Wheel Range",
				"Max power-of-2 steps from normal speed (0 = ×1, 4 = ×16)", "number", 4, 1, 6);
			const mouse_horizontal_sensitivity = addSetting(
				"mouse_horizontal_sensitivity", "Mouse Horizontal Sensitivity",
				"Mouse sensitivity for horizontal look rotation", "number", 0.005, 0.001, 0.01);
			const mouse_vertical_sensitivity = addSetting(
				"mouse_vertical_sensitivity", "Mouse Vertical Sensitivity",
				"Mouse sensitivity for vertical look rotation", "number", 0.005, 0.001, 0.01);
			const invert_pitch = addSetting(
				"invert_pitch", "Mouse Invert Vertical Axis",
				"Invert the vertical mouse look direction", "toggle", true);
			const enabled = addSetting(
				"enabled", "Enabled",
				"Enable the Fly Mode navigation toggle in the View menu", "toggle", false);

			const fly_mode_toggle = deleteOnUnload(new Toggle("fly_mode_enabled", {
				name: "Fly Mode", icon: "sports_esports", category: "navigate", value: false,
				linked_setting: enabled.id,
			}));
			MenuBar.menus.view.addAction(fly_mode_toggle);

			// Extend the native Swap Tools action so its shortcut and normal input routing still apply.
			const swapTools = BarItems.swap_tools;
			const originalSwap = swapTools.onClick;
			const transformTools = [BarItems.move_tool, BarItems.resize_tool, BarItems.rotate_tool];
			function cycleTransformTools(event) {
				if (!(Modes.edit || Modes.display) || !transformTools.includes(Toolbox.selected)) {
					return originalSwap.call(this, event);
				}
				if (event?.repeat) return;
				const available = transformTools.filter(tool => Condition(tool.condition));
				const current = available.indexOf(Toolbox.selected);
				if (available.length) available[(current + 1) % available.length].select();
			}
			swapTools.onClick = cycleTransformTools;
			disposers.push(() => {
				if (swapTools.onClick === cycleTransformTools) swapTools.onClick = originalSwap;
			});

			// Reserve the native camera controls on press, but keep a tap as a context click.
			let gesture = null;
			let activation_timer = null;
			function activate() {
				if (!gesture || is_active) return;
				clearTimeout(activation_timer);
				is_active = true;
				const current = gesture;
				const {canvas, controls} = current.preview;
				current.preview.static_rclick = false;
				captured_target_distance = controls.object.position.distanceTo(controls.target);
				// Mouse look already works while the browser is acquiring pointer lock.
				canvas.requestPointerLock()?.then(() => {
					if (gesture !== current && document.pointerLockElement === canvas && gesture?.preview.canvas !== canvas) {
						document.exitPointerLock();
					}
				}).catch(() => {
					if (gesture === current) deactivate();
				});
			}

			function deactivate() {
				if (!gesture) return;
				const {canvas, controls} = gesture.preview;
				gesture = null;
				clearTimeout(activation_timer);
				is_active = false;
				pressed_keys_codes.clear();
				if (document.pointerLockElement === canvas) document.exitPointerLock();
				captured_target_distance = 0;
				controls.enabled = true;
			}

			function addDocumentEventListener(type, listener, options) {
				document.addEventListener(type, listener, options);
				disposers.push(() => {document.removeEventListener(type, listener, options)});
				return listener;
			};
			function addBlockbenchListener(type, listener) {
				Blockbench.addListener(type, listener);
				disposers.push(() => {Blockbench.removeListener(type, listener)});
				return listener;
			};

			const focusViews = deleteOnUnload(new KeybindItem("fly_mode_focus_selection_all_views", {
				name: "Center Selection in All Views", icon: "center_focus_strong", category: "view",
				keybind: new Keybind({key: "F"})
			}));

			function centerSelectionInAllViews() {
				const center = new Vector3();
				if (Modes.display) Transformer.getWorldPosition(center);
				else center.fromArray(getSelectionCenter()).add(scene.position);

				const offset = new Vector3();
				for (const preview of Preview.all) {
					if (preview.offscreen || !preview.canvas.closest("#preview") ||
						!preview.canvas.getClientRects().length || !preview.controls.enabled) continue;
					// Translate the camera and its orbit point together to preserve framing scale and angle.
					offset.subVectors(center, preview.controls.target);
					preview.camera.position.add(offset);
					preview.controls.target.copy(center);
					preview.controls.update();
				}
			}

			deleteOnUnload(Blockbench.on("press_key", data => {
				const {keyCode, repeat} = data.event;
				// A held flight key can keep repeating after the mouse button is released.
				if (repeat && captured_until_keyup.has(keyCode)) {
					data.capture();
					return;
				}
				// F normally opens Action Control. Only take it for a selection in the model workspace.
				if (!gesture && focusViews.keybind.isTriggered(data.event) &&
					Project && !Format.image_editor && (Outliner.selected.length || Group.first_selected) &&
					(Prop.active_panel === 'preview' || Prop.active_panel === 'outliner') &&
					!data.input_in_focus && !getFocusedTextInput() && !Dialog.open && !Menu.open) {
					if (!repeat) centerSelectionInAllViews();
					data.capture();
					return;
				}
				if (!gesture || getFocusedTextInput()) return;
				if (!navigation_keybinds.find(k => k.keybind.key === keyCode)) return;
				activate();
				pressed_keys_codes.add(keyCode);
				captured_until_keyup.add(keyCode);
				data.capture();
			}));
			addDocumentEventListener("keyup", event => {
				pressed_keys_codes.delete(event.keyCode);
				captured_until_keyup.delete(event.keyCode);
			});

			addDocumentEventListener("mousedown", event => {
				const preview = Preview.selected;
				if (event.button !== 2 || event.buttons !== 2 || gesture || !enabled.value ||
					!preview || preview.isOrtho || !preview.controls.enabled || event.target !== preview.canvas) return;
				gesture = {preview, locked: false};
				preview.controls.enabled = false;
				activation_timer = setTimeout(activate, 200);
			}, true);

			addDocumentEventListener("mouseup", event => {
				if (event.button === 2) deactivate();
			}, true);
			addDocumentEventListener("pointerlockchange", () => {
				if (!gesture) return;
				if (document.pointerLockElement === gesture.preview.canvas) gesture.locked = true;
				else if (gesture.locked) deactivate();
			});
			function onWindowBlur() {
				captured_until_keyup.clear();
				deactivate();
			}
			window.addEventListener("blur", onWindowBlur);
			disposers.push(() => window.removeEventListener("blur", onWindowBlur));
			addDocumentEventListener("mousemove", event => {
				if (!gesture) return;
				if (!(event.buttons & 2)) return deactivate();
				const {movementX, movementY} = event;
				if (!movementX && !movementY) return;
				activate();
				const {object, target} = gesture.preview.controls;

				temp_camera_euler.setFromQuaternion(object.quaternion, "YXZ");
				temp_camera_euler.x = Math.clamp(
					temp_camera_euler.x + -movementY * mouse_vertical_sensitivity.value * (invert_pitch.value ? -1.0 : 1.0),
					-MAX_PITCH_ANGLE, MAX_PITCH_ANGLE);
				object.quaternion.setFromEuler(temp_camera_euler);

				object.rotateOnWorldAxis(NormalY, -movementX * mouse_horizontal_sensitivity.value);

				object.getWorldDirection(target)
					.multiplyScalar(captured_target_distance)
					.add(object.position);
			})

			let speed_toast_timer = null;
			addDocumentEventListener("wheel", (event) => {
				if (!is_active) return;
				event.preventDefault();
				const step = event.deltaY > 0 ? -1 : event.deltaY < 0 ? 1 : 0;
				if (step === 0) return;
				speed_iteration = Math.clamp(speed_iteration + step, -speed_wheel_step.value, speed_wheel_step.value);
				runtime_speed_multiplier = Math.pow(2, speed_iteration);
				clearTimeout(speed_toast_timer);
				speed_toast_timer = setTimeout(() => {
					Blockbench.showQuickMessage("Fly speed: ×" + runtime_speed_multiplier.toFixed(1), 500);
				}, 50);
			}, {passive: false});

			addBlockbenchListener("render_frame", () => {
				if (!is_active || !pressed_keys_codes.size) return;
				temp_movement.set(0.0, 0.0, 0.0);
				if (pressed_keys_codes.has(move_forward .keybind.key)) temp_movement.z -= 1;
				if (pressed_keys_codes.has(move_backward.keybind.key)) temp_movement.z += 1;
				if (pressed_keys_codes.has(move_left    .keybind.key)) temp_movement.x -= 1;
				if (pressed_keys_codes.has(move_right   .keybind.key)) temp_movement.x += 1;
				const { object, target } = gesture.preview.controls;
				// WASD follows the view. Q and E change height along the world's Y axis.
				temp_movement.applyEuler(object.rotation);
				if (pressed_keys_codes.has(move_down    .keybind.key)) temp_movement.y -= 1;
				if (pressed_keys_codes.has(move_up      .keybind.key)) temp_movement.y += 1;
				if (temp_movement.lengthSq() === 0) return;
				temp_movement.normalize();

				const speed = base_speed.value * 0.01 * runtime_speed_multiplier * (
					pressed_keys_codes.has(move_faster.keybind.key) ?  move_faster_multiplier.value :
					pressed_keys_codes.has(move_slower.keybind.key) ?  move_slower_multiplier.value :
					1.0);
				
				temp_movement.multiplyScalar(speed);

				object.position.add(temp_movement);
				target.add(temp_movement);
			});

			disposers.push(deactivate);
			disposers.push(() => clearTimeout(speed_toast_timer));
		},
		onunload() {
			for (const disposer of disposers.reverse())
				disposer();
			disposers.length = 0;
		},
	});
})();
