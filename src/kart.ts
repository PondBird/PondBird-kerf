/**
 * A go-kart as build_model takes it: an engine turns a small sprocket, a chain
 * turns the big one on a solid rear axle, and the axle turns the wheels.
 */
import type { ModelChange } from './core/program';

export const KART = {
  vars: { RR: 140, RF: 130, rear_y: 525, front_y: -525, track_r: 560, track_f: 530, m: 4, t1: 11, t2: 55 },
  parts: [
    { ref: 'frame', name: 'Frame', shape: 'pipe', path: [[-270, 560, 65], [-315, 300, 65], [-300, -300, 65], [-300, -540, 65], [-180, -560, 65], [180, -560, 65], [300, -540, 65], [300, -300, 65], [315, 300, 65], [270, 560, 65], [-270, 560, 65]], diameter: 32, corners: 'bend', bend_radius: 60, color: '#d8dde0', material: 'steel', weighs: 28 },
    { ref: 'crossbars', name: 'Cross tube', shape: 'cylinder', diameter: 28, from: [-300, '-330+i*300', 65], to: [300, '-330+i*300', 65], repeat: 3, color: '#d8dde0', material: 'steel', weighs: 3 },
    { ref: 'tray', name: 'Floor tray', shape: 'extrude', plane: 'top', points: [[-285, -520], [285, -520], [285, -60], [200, 40], [-200, 40], [-285, -60]], span: [44, 49], color: '#2b2e31', material: 'aluminium' },
    { ref: 'front_bumper', name: 'Front bumper', shape: 'pipe', path: [[-250, -555, 70], [-250, -740, 95], [250, -740, 95], [250, -555, 70]], diameter: 22, corners: 'bend', bend_radius: 60, color: '#d8dde0', material: 'steel', weighs: 2 },
    { ref: 'nose', name: 'Nose', shape: 'loft', axis: 'y', at: [0, 0, 0], sections: [{ z: -800, kind: 'rect', width: 330, height: 50, corner_radius: 20, offset: [0, -95] }, { z: -700, kind: 'rect', width: 380, height: 110, corner_radius: 40, offset: [0, -125] }, { z: -560, kind: 'rect', width: 330, height: 170, corner_radius: 45, offset: [0, -185] }, { z: -430, kind: 'rect', width: 230, height: 150, corner_radius: 45, offset: [0, -235] }], smooth: true, color: '#c62828', material: 'abs', weighs: 2 },
    { ref: 'pods', name: 'Side pod', shape: 'sculpt', items: [{ kind: 'box', at: [415, 20, 125], size: [190, 600, 130], round: 50 }], mirror: 'x', color: '#c62828', material: 'abs', weighs: 2 },
    { ref: 'pod_bars', name: 'Pod bar', shape: 'cylinder', diameter: 20, from: [290, '-120+i*280', 80], to: [380, '-120+i*280', 95], repeat: 2, mirror: 'x', color: '#d8dde0', material: 'steel', weighs: 0.3 },
    { ref: 'seat', name: 'Seat', shape: 'extrude', plane: 'right', points: [[-140, 150], [-130, 72], [150, 72], [215, 130], [330, 455], [292, 468], [178, 150], [130, 112], [-95, 112], [-105, 155]], span: [-175, 175], edge_radius: 10, color: '#202225', material: 'abs', weighs: 4 },
    { ref: 'column', name: 'Steering column', shape: 'cylinder', diameter: 20, from: [0, -430, 75], to: [0, -205, 350], color: '#8d969d', material: 'steel' },
    { ref: 'steering_wheel', name: 'Steering wheel', parts: [{ shape: 'torus', major_diameter: 290, minor_diameter: 26, color: '#202225', material: 'rubber', name: 'Steering wheel' }, { shape: 'box', size: [270, 34, 8], corner_radius: 4, color: '#c0c4c7', material: 'aluminium', name: 'Steering wheel spokes' }, { shape: 'cylinder', diameter: 60, from: [0, 0, -14], to: [0, 0, 10], color: '#c62828', material: 'abs', name: 'Steering wheel boss' }], at: [0, -200, 356], turn: [-39, 0, 0] },
    { ref: 'pedals', name: 'Pedal', shape: 'box', size: [55, 8, 120], at: [150, -470, 120], turn: [-20, 0, 0], mirror: 'x', corner_radius: 3, color: '#c0c4c7', material: 'aluminium' },
    { ref: 'engine', name: 'Engine', shape: 'box', from: [250, 235, 72], to: [385, 375, 205], edge_radius: 10, color: '#6d757c', material: 'aluminium', weighs: 14 },
    { ref: 'fins', name: 'Cooling fin', shape: 'box', size: [150, 130, 6], at: [318, 305, '216+i*14'], corner_radius: 12, repeat: 6, color: '#aab1b6', material: 'aluminium', weighs: 0.3 },
    { ref: 'cylinder_head', name: 'Cylinder', shape: 'cylinder', diameter: 95, from: [318, 305, 200], to: [318, 305, 312], color: '#8d969d', material: 'aluminium', weighs: 2 },
    { ref: 'exhaust', name: 'Exhaust', shape: 'pipe', path: [[318, 352, 262], [318, 440, 250], [400, 500, 235], [430, 640, 230]], diameter: 38, wall: 2, color: '#3b3f43', material: 'steel' },
    { ref: 'axle', name: 'Rear axle', shape: 'cylinder', diameter: 40, from: ['-track_r-40', 'rear_y', 'RR'], to: ['track_r+40', 'rear_y', 'RR'], color: '#b8bdc1', material: 'steel', weighs: 5 },
    { ref: 'bearings', name: 'Axle bearing', shape: 'box', size: [34, 80, 110], at: [285, 'rear_y', 112], mirror: 'x', edge_radius: 6, color: '#4b5157', material: 'aluminium', cut: [{ shape: 'cylinder', diameter: 41, from: [200, 'rear_y', 'RR'], to: [400, 'rear_y', 'RR'] }] },
    { ref: 'rear_wheels', name: 'Rear wheel', parts: [{ shape: 'revolve', axis: 'x', profile: [[66, -95], [128, -95], ['RR', -78], ['RR', 78], [128, 95], [66, 95]], to_axis: false, color: '#1d1f21', material: 'rubber', name: 'Tyre' }, { shape: 'revolve', axis: 'x', profile: [[20, -60], [68, -90], [68, 90], [20, 30]], to_axis: false, color: '#c9ced2', material: 'aluminium', name: 'Rim', cut: [{ shape: 'cylinder', diameter: 20, axis: 'x', span: [-120, 120], at: [0, '47*cos(i*60)', '47*sin(i*60)'], repeat: 6 }] }], at: ['track_r', 'rear_y', 'RR'], mirror: 'x', weighs: 4 },
    { ref: 'front_wheels', name: 'Front wheel', parts: [{ shape: 'revolve', axis: 'x', profile: [[66, -62], [118, -62], ['RF', -48], ['RF', 48], [118, 62], [66, 62]], to_axis: false, color: '#1d1f21', material: 'rubber', name: 'Tyre' }, { shape: 'revolve', axis: 'x', profile: [[0, -40], [68, -58], [68, 58], [0, 15]], color: '#c9ced2', material: 'aluminium', name: 'Rim', cut: [{ shape: 'cylinder', diameter: 20, axis: 'x', span: [-120, 120], at: [0, '45*cos(i*60)', '45*sin(i*60)'], repeat: 6 }] }], at: ['track_f', 'front_y', 'RF'], mirror: 'x', weighs: 3 },
    { ref: 'stubs', name: 'Stub axle', shape: 'cylinder', diameter: 24, from: [285, 'front_y', 75], to: ['track_f-45', 'front_y', 'RF'], mirror: 'x', color: '#8d969d', material: 'steel' },
    { ref: 'drive_sprocket', name: 'Drive sprocket', shape: 'gear', module: 'm', teeth: 't1', thickness: 6, at: [225, 305, 'RR'], axis: 'x', color: '#c9a24a', material: 'steel', add: [{ shape: 'cylinder', diameter: 20, from: [222, 305, 'RR'], to: [250, 305, 'RR'] }] },
    { ref: 'axle_sprocket', name: 'Axle sprocket', shape: 'gear', module: 'm', teeth: 't2', thickness: 6, bore: 40, at: [225, 'rear_y', 'RR'], axis: 'x', color: '#c9a24a', material: 'aluminium', cut: [{ shape: 'cylinder', diameter: 42, from: [200, 'rear_y+68*cos(i*60)', 'RR+68*sin(i*60)'], to: [250, 'rear_y+68*cos(i*60)', 'RR+68*sin(i*60)'], repeat: 6 }] },
    { ref: 'chain', name: 'Chain', shape: 'belt', around: ['drive_sprocket', 'axle_sprocket'], width: 9, thickness: 6, color: '#33373a', material: 'steel' },
  ],
  joints: [
    { part: 'axle', turns_on: 'frame', toward: '-y' },
    { part: ['rear_wheels', 'axle_sprocket'], fixed_to: 'axle' },
    { part: 'front_wheels', turns_on: 'frame', steer: 26 },
    { part: 'drive_sprocket', turns_on: 'engine', motor: { torque: 8, rpm: 6000, watts: 4500 } },
    { chain: ['drive_sprocket', 'axle_sprocket'] },
  ],
} as unknown as ModelChange;
