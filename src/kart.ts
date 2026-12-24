/**
 * A go-kart as build_model takes it, from parts you can buy or make: a 212 cc
 * engine with a centrifugal clutch, #35 chain to a 60-tooth sprocket on a
 * keyed 1 in live axle in pillow blocks, and front wheels on knuckles joined
 * by a tie rod. The front is toward -y, and x = 0 is its middle.
 */
import type { ModelChange } from './core/program';

const RED = '#c62828', STEEL = '#c3c9ce', DARK = '#2b2e31';
/** The steering column's line: from its foot by the tie rod up toward the driver. */
const up = (t: number) => [0, Math.round((-604 + 0.754 * t) * 100) / 100, Math.round((179 + 0.657 * t) * 100) / 100];

export const KART = {
  vars: { RR: 147.5, RF: 130, rear_y: 600, front_y: -640, rail: 270, nose: 190, rail_z: 90, eng_x: -60, eng_y: 353.5, eng_z: 218, chain_x: 50, king: 335, track_f: 430, track_r: 410 },
  parts: [
    // what is bought comes first, so the frame can be drilled for it
    { ref: 'engine', name: 'Engine', component: 'petrol-engine', options: { size: '212 cc' }, at: ['eng_x', 'eng_y', 'eng_z'], axis: 'x' },
    { ref: 'clutch', name: 'Clutch', component: 'centrifugal-clutch', options: { type: '#35, 12 teeth, 3/4 in' }, at: ['chain_x', 'eng_y', 'eng_z'], axis: '-x' },
    { ref: 'axle', name: 'Rear axle', component: 'keyed-shaft', options: { diameter: '1 in', length: 1016 }, at: [0, 'rear_y', 'RR'], axis: 'x' },
    { ref: 'axle_sprocket', name: 'Axle sprocket', component: 'sprocket', options: { chain: '#35', teeth: 60, bore: '1 in' }, at: ['chain_x', 'rear_y', 'RR'], axis: 'x' },
    { ref: 'chain', name: 'Chain', shape: 'belt', around: ['clutch', 'axle_sprocket'], color: '#4a4e52' },
    { ref: 'bearings', name: 'Axle bearing', component: 'pillow-block', options: { bore: '1 in' }, at: ['rail', 'rear_y', 'RR'], axis: 'x', mirror: 'x' },
    { ref: 'rear_wheels', name: 'Rear wheel', component: 'kart-wheel', options: { size: '11x7.10-5', bore: '1 in, keyed' }, at: ['track_r', 'rear_y', 'RR'], axis: 'x', mirror: 'x' },
    { ref: 'rear_tyres', name: 'Rear tyre', component: 'kart-tyre', options: { size: '11x7.10-5' }, at: ['track_r', 'rear_y', 'RR'], axis: 'x', mirror: 'x' },
    { ref: 'front_wheels', name: 'Front wheel', component: 'kart-wheel', options: { size: '10x4.50-5', bore: '5/8 in, bearings' }, at: ['track_f', 'front_y', 'RF'], axis: 'x', mirror: 'x' },
    { ref: 'front_tyres', name: 'Front tyre', component: 'kart-tyre', options: { size: '10x4.50-5' }, at: ['track_f', 'front_y', 'RF'], axis: 'x', mirror: 'x' },
    // the frame: 32 mm tube, 2.5 mm thick, welded
    { ref: 'frame', name: 'Frame', shape: 'pipe', path: [[0, 720, 'rail_z'], ['-rail', 720, 'rail_z'], ['-rail', -250, 'rail_z'], ['-nose', -420, 'rail_z'], ['-nose', -760, 'rail_z'], ['nose', -760, 'rail_z'], ['nose', -420, 'rail_z'], ['rail', -250, 'rail_z'], ['rail', 720, 'rail_z'], [0, 720, 'rail_z']], diameter: 32, wall: 2.5, corners: 'bend', bend_radius: 60, color: RED, material: 'steel', cut: [{ shape: 'bolt_holes', of: 'bearings', depth: 60 }] },
    { ref: 'cross_tubes', name: 'Cross tube', shape: 'tube', outer_diameter: 32, inner_diameter: 27, from: ['-rail+14', 'y', 'rail_z'], to: ['rail-14', 'y', 'rail_z'], repeat: { y: [-165, 45, 'eng_y-46', 'eng_y+46'] }, color: RED, material: 'steel' },
    { ref: 'pedal_tube', name: 'Pedal tube', shape: 'tube', outer_diameter: 25, inner_diameter: 20, from: ['-nose+14', -700, 'rail_z'], to: ['nose-14', -700, 'rail_z'], color: RED, material: 'steel' },
    { ref: 'front_beam', name: 'Front beam', shape: 'tube', outer_diameter: 32, inner_diameter: 26, from: ['-king+29', 'front_y', 122], to: ['king-29', 'front_y', 122], color: RED, material: 'steel' },
    { ref: 'yokes', name: 'Kingpin yoke', shape: 'box', from: ['king-29', 'front_y-20', 97], to: ['king-23', 'front_y+20', 163], add: [{ shape: 'box', from: ['king-24', 'front_y-20', 97], to: ['king+18', 'front_y+20', 103] }, { shape: 'box', from: ['king-24', 'front_y-20', 157], to: ['king+18', 'front_y+20', 163] }], cut: [{ shape: 'cylinder', diameter: 12.4, from: ['king', 'front_y', 90], to: ['king', 'front_y', 170] }], mirror: 'x', color: RED, material: 'steel' },
    { ref: 'kingpins', name: 'Kingpin bolt', shape: 'cylinder', diameter: 12, from: ['king', 'front_y', 88], to: ['king', 'front_y', 163], add: [{ shape: 'polygon', sides: 6, diameter: 21, from: ['king', 'front_y', 163], to: ['king', 'front_y', 171] }, { shape: 'polygon', sides: 6, diameter: 21, from: ['king', 'front_y', 87], to: ['king', 'front_y', 97] }], mirror: 'x', color: STEEL, material: 'steel' },
    { ref: 'engine_plate', name: 'Engine plate', shape: 'box', from: ['eng_x-76', 'eng_y-104', 106], to: ['eng_x+72', 'eng_y+104', 112], color: DARK, material: 'steel', cut: [{ shape: 'bolt_holes', of: 'engine', slot: 24 }] },
    { ref: 'bearing_plates', name: 'Bearing plate', shape: 'box', from: ['rail-20', 'rear_y-75', 106], to: ['rail+20', 'rear_y+75', 111], mirror: 'x', color: DARK, material: 'steel', cut: [{ shape: 'bolt_holes', of: 'bearings', depth: 60 }] },
    { ref: 'floor', name: 'Floor pan', shape: 'extrude', plane: 'top', points: [['-nose+45', -750], ['nose-45', -750], ['nose', -705], ['nose', -420], ['rail', -250], ['rail', 'eng_y-34'], ['-rail', 'eng_y-34'], ['-rail', -250], ['-nose', -420], ['-nose', -705]], span: [71, 74], color: '#8d969d', material: 'aluminium' },
    // steering
    { ref: 'knuckles', name: 'Steering knuckle', shape: 'cylinder', diameter: 30, from: ['king', 'front_y', 104], to: ['king', 'front_y', 156], add: [{ shape: 'cylinder', diameter: 15.875, from: ['king+10', 'front_y', 'RF'], to: ['track_f+62', 'front_y', 'RF'] }, { shape: 'cylinder', diameter: 24, from: ['king+10', 'front_y', 'RF'], to: ['track_f-42.5', 'front_y', 'RF'] }, { shape: 'cylinder', diameter: 26, from: ['track_f+42.5', 'front_y', 'RF'], to: ['track_f+55', 'front_y', 'RF'] }, { shape: 'box', from: ['king-8', 'front_y+8', 119], to: ['king+8', 'front_y+87', 125] }], cut: [{ shape: 'cylinder', diameter: 12.4, from: ['king', 'front_y', 90], to: ['king', 'front_y', 170] }, { shape: 'cylinder', diameter: 8.4, from: ['king', 'front_y+75', 110], to: ['king', 'front_y+75', 135] }], mirror: 'x', color: STEEL, material: 'steel' },
    { ref: 'tie_rod', name: 'Tie rod', shape: 'cylinder', diameter: 12, from: ['-king-10', 'front_y+75', 134], to: ['king+10', 'front_y+75', 134], add: [{ shape: 'cylinder', diameter: 8, from: ['king', 'front_y+75', 112], to: ['king', 'front_y+75', 146] }, { shape: 'cylinder', diameter: 8, from: ['-king', 'front_y+75', 112], to: ['-king', 'front_y+75', 146] }, { shape: 'cylinder', diameter: 8, from: [0, 'front_y+75', 134], to: [0, -548.4, 148.5] }], color: STEEL, material: 'steel' },
    { ref: 'column', name: 'Steering column', shape: 'cylinder', diameter: 16, from: up(10), to: up(420), color: STEEL, material: 'steel', add: [{ shape: 'extrude', at: up(14), turn: [-48.93, 0, 0], points: [[-10, -10], [10, -10], [12, 40], [12, 76], [5.5, 76], [5.5, 48], [-5.5, 48], [-5.5, 76], [-12, 76], [-12, 40]], height: 6 }] },
    { ref: 'column_bushes', name: 'Column bush', shape: 'tube', outer_diameter: 26, inner_diameter: 16.6, from: up(18), to: up(48), color: RED, material: 'steel' },
    { ref: 'column_foot', name: 'Column bracket', shape: 'extrude', plane: 'right', points: [[-652, 134], [-636, 137], [-630, 190], [-609, 208], [-597, 202], [-575, 217], [-582, 226], [-642, 214]], span: [-4, 4], color: RED, material: 'steel', cut: [{ shape: 'cylinder', diameter: 25.6, from: up(0), to: up(70) }] },
    { ref: 'column_top_bush', name: 'Upper column bush', shape: 'tube', outer_diameter: 26, inner_diameter: 16.6, from: up(240), to: up(270), color: RED, material: 'steel' },
    { ref: 'hoop', name: 'Steering hoop', shape: 'pipe', path: [['-nose', -450, 104], [-80, -397, 330], [80, -397, 330], ['nose', -450, 104]], diameter: 20, wall: 2, corners: 'bend', bend_radius: 45, color: RED, material: 'steel', cut: [{ shape: 'cylinder', diameter: 25.6, from: up(200), to: up(330) }] },
    { ref: 'steering_wheel', name: 'Steering wheel', component: 'steering-wheel', at: up(420), turn: [-48.93, 0, 0] },
    // the driver
    { ref: 'seat', name: 'Seat', component: 'kart-seat', at: [0, -80, 106] },
    // the pedals: each on a sleeve that turns on the pedal tube, held in place by a collar either side; the right foot has the throttle
    { ref: 'throttle_pedal', name: 'Throttle pedal', shape: 'tube', outer_diameter: 31, inner_diameter: 25.6, from: [-136, -700, 'rail_z'], to: [-104, -700, 'rail_z'], add: [{ shape: 'extrude', plane: 'right', points: [[-704.1, 'rail_z+14.2'], [-692.2, 'rail_z+12.5'], [-670.1, 'rail_z+169.5'], [-682.0, 'rail_z+171.2']], span: [-126, -114] }, { shape: 'box', size: [64, 5, 83], at: [-120, -672.6, 'rail_z+134'], turn: [-8, 0, 0] }], color: STEEL, material: 'steel' },
    { ref: 'brake_pedal', name: 'Brake pedal', shape: 'tube', outer_diameter: 31, inner_diameter: 25.6, from: [104, -700, 'rail_z'], to: [136, -700, 'rail_z'], add: [{ shape: 'extrude', plane: 'right', points: [[-704.1, 'rail_z+14.2'], [-692.2, 'rail_z+12.5'], [-670.1, 'rail_z+169.5'], [-682.0, 'rail_z+171.2']], span: [114, 126] }, { shape: 'box', size: [64, 5, 83], at: [120, -672.6, 'rail_z+134'], turn: [-8, 0, 0] }], color: STEEL, material: 'steel' },
    { ref: 'pedal_collars', name: 'Pedal collar', shape: 'tube', outer_diameter: 31, inner_diameter: 25, from: ['x-4', -700, 'rail_z'], to: ['x+4', -700, 'rail_z'], repeat: { x: [-141, -99, 99, 141] }, color: DARK, material: 'steel' },
    { ref: 'throttle_cable', name: 'Throttle cable', shape: 'pipe', path: [[-120, -660, 140.5], [-120, -618, 140.5], [-120, -588, 110], [-120, -545, 92], [-150, -430, 92], [-225, -240, 109], [-225, 130, 109], [-196, 206, 150], [-150, 236, 267], [-106, 236, 267]], diameter: 5, corners: 'bend', bend_radius: 25, color: DARK, material: 'nylon' },
    { ref: 'brake_cable', name: 'Brake cable', shape: 'pipe', path: [[120, -660, 140.5], [120, -618, 140.5], [120, -588, 110], [110, -540, 80], [60, -400, 80], [-190, -330, 80], [-236, -235, 109], [-236, 470, 109], [-200, 560, 112], [-168, 656, 130]], diameter: 5, corners: 'bend', bend_radius: 25, color: DARK, material: 'nylon' },
    { ref: 'bumper', name: 'Front bumper', shape: 'pipe', path: [[-120, -774, 90], [-120, -850, 105], [120, -850, 105], [120, -774, 90]], diameter: 25, wall: 2, corners: 'bend', bend_radius: 45, color: RED, material: 'steel' },
    { ref: 'side_bars', name: 'Side bar', shape: 'pipe', path: [['rail+15', 380, 'rail_z'], [400, 330, 110], [400, -190, 110], ['rail+15', -220, 'rail_z']], diameter: 25, wall: 2, corners: 'bend', bend_radius: 60, mirror: 'x', color: RED, material: 'steel' },
    // the brake: a disc on the axle and a caliper on the frame
    { ref: 'brake_disc', name: 'Brake disc', shape: 'cylinder', diameter: 180, from: [-152, 'rear_y', 'RR'], to: [-148, 'rear_y', 'RR'], add: [{ shape: 'cylinder', diameter: 50, from: [-149, 'rear_y', 'RR'], to: [-120, 'rear_y', 'RR'] }], cut: [{ shape: 'cylinder', diameter: 25.5, from: [-160, 'rear_y', 'RR'], to: [-110, 'rear_y', 'RR'] }, { shape: 'cylinder', diameter: 24, from: [-160, 'rear_y+50*cos(i*60)', 'RR+50*sin(i*60)'], to: [-140, 'rear_y+50*cos(i*60)', 'RR+50*sin(i*60)'], repeat: 6 }], color: '#aab1b6', material: 'steel' },
    // in two halves, as real ones are: the slot between them could not be milled in one piece
    { ref: 'caliper', name: 'Brake caliper, inner half', shape: 'box', from: [-176, 655, 118], to: [-150, 707, 178], cut: [{ shape: 'box', from: [-154, 640, 100], to: [-140, 697, 200] }], color: '#c9a24a', material: 'aluminium' },
    { ref: 'caliper_outer', name: 'Brake caliper, outer half', shape: 'box', from: [-150, 655, 118], to: [-124, 707, 178], cut: [{ shape: 'box', from: [-160, 640, 100], to: [-146, 697, 200] }], color: '#c9a24a', material: 'aluminium' },
    { ref: 'caliper_bracket', name: 'Caliper bracket', shape: 'box', from: [-182, 655, 104], to: [-176, 728, 178], color: RED, material: 'steel' },
  ],
  joints: [
    { part: 'axle', turns_on: 'frame', toward: '-y' },
    { part: ['axle_sprocket', 'rear_wheels', 'rear_tyres', 'brake_disc'], fixed_to: 'axle' },
    { part: 'clutch', turns_on: 'engine' },
    { ref: 'steer', part: 'knuckles', turns_on: 'frame', axis: 'z', at: ['king*(1-2*i)', 'front_y', 'RF'], steer: 26, repeat: 2 },
    { part: ['front_wheels', 'front_tyres'], turns_on: 'knuckles' },
    { part: 'tie_rod', slides_on: 'frame', axis: 'x', range: [-36, 36] },
    { ref: 'steering', part: ['column', 'steering_wheel'], turns_on: 'frame', axis: [0, 0.754, 0.657], at: up(100) },
    { ref: 'throttle', part: 'throttle_pedal', turns_on: 'pedal_tube', axis: 'x', at: [-120, -700, 'rail_z'], range: [0, 20], pedal: 'throttle' },
    { ref: 'brake', part: 'brake_pedal', turns_on: 'pedal_tube', axis: 'x', at: [120, -700, 'rail_z'], range: [0, 20], pedal: 'brake', brakes: 'axle', torque: 200 },
    { rack: ['knuckles', 'tie_rod'], lead: 471.2 },
    { rack: ['column', 'tie_rod'], lead: 412 },
  ],
} as unknown as ModelChange;
