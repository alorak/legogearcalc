(() => {
    const results = [];

    function record(name, ok, detail = '') {
        results.push({ name, ok: Boolean(ok), detail: String(detail || '') });
    }

    function expect(name, condition, detail = '') {
        record(name, condition, detail);
    }

    function resetBoard(beams = 3) {
        beamCount = beams;
        boardState = Array.from({ length: beams }, () => new Array(11).fill(null));
        axleState = Array.from(
            { length: beams },
            () => Array.from({ length: 11 }, createAxleState)
        );
        motorPosition = null;
        gearConnectionsMap = {};
    }

    function gear(teeth) {
        return GEARS.find(item => item.teeth === teeth);
    }

    function bush() {
        return GEARS.find(item => item.type === 'bush');
    }

    function placeRaw(beamIndex, holeIndex, template, angle = 0, layerTemplate = null) {
        boardState[beamIndex][holeIndex] =
            instantiatePlacedGear(template, beamIndex, holeIndex, angle);

        if (layerTemplate) {
            boardState[beamIndex][holeIndex].nextLayer =
                instantiatePlacedGear(layerTemplate, beamIndex, holeIndex, angle);
        }

        setAxleAngle(beamIndex, holeIndex, angle);
    }

    // Placement and phase regression cases.
    resetBoard(1);
    placeRaw(0, 0, gear(8), 0);
    let placement = analyzeGearPlacement(0, 1, gear(8), 0);
    expect(
        'Adjacent 8T + 8T is accepted',
        placement.ok,
        JSON.stringify(placement)
    );
    expect(
        'Adjacent 8T gets the 22.5° half-tooth phase',
        placement.ok && circularDistance(placement.angle, 22.5, 45) < 1e-8,
        'angle=' + placement.angle
    );

    resetBoard(1);
    placeRaw(0, 0, bush(), 0);
    placement = analyzeGearPlacement(0, 1, gear(8), 0);
    expect(
        'Bush next to 8T is rejected as a physical collision',
        !placement.ok && placement.reason === 'collision',
        JSON.stringify(placement)
    );

    // Two free 8T gears whose phases disagree: a real builder just turns one of them.
    resetBoard(1);
    placeRaw(0, 0, gear(8), 0);
    placeRaw(0, 2, gear(8), 22.5);
    placement = analyzeGearPlacement(0, 1, gear(8), 0);
    expect(
        'Free neighbors with different tooth phases are turned to fit, not rejected',
        placement.ok && placement.rotations.length === 1,
        JSON.stringify(placement)
    );
    expect(
        'Turning a neighbor is only a preview until the gear is committed',
        getAxleAngle(0, 2) === 22.5,
        'angle=' + getAxleAngle(0, 2)
    );
    if (placement.ok) {
        applyAxleRotations(placement.rotations);
        placeRaw(0, 1, gear(8), placement.angle);
        const network = analyzeGearNetworkForItems(collectBoardGearItems());
        expect(
            'After turning, the three 8T gears all mesh',
            network.isValid &&
                network.connections.filter(connection => connection.type === 'valid').length === 2,
            JSON.stringify(network.connections)
        );
    }

    // Neighbors already linked to each other cannot be turned independently.
    resetBoard(1);
    placeRaw(0, 0, gear(8), 0);
    placeRaw(0, 1, gear(8), 22.5);
    placeRaw(0, 0, gear(8), 0, gear(8));
    setAxleAngle(0, 0, 0);
    placement = analyzeGearPlacement(0, 1, gear(8), 1);
    expect(
        'A layer gear on a linked axle keeps the linked phase',
        placement.ok && placement.rotations.length === 0 && placement.angle === 22.5,
        JSON.stringify(placement)
    );

    resetBoard(2);
    const verticalRelation = classifyGearPair(
        { beamIndex: 0, holeIndex: 0, gear: gear(8) },
        { beamIndex: 1, holeIndex: 0, gear: gear(8) }
    );
    expect(
        'Vertically adjacent 8T gears are not falsely classified as meshing',
        verticalRelation.type !== 'mesh',
        JSON.stringify(verticalRelation)
    );

    // Axle source-of-truth regression.
    resetBoard(1);
    placeRaw(0, 0, gear(8), 0, gear(24));
    setAxleAngle(0, 0, 37);
    setAxleVelocity(0, 0, -0.5);
    expect(
        'Stacked gears share one axle angle',
        boardState[0][0].angle === 37 &&
            boardState[0][0].nextLayer.angle === 37
    );
    expect(
        'Stacked gears share one axle velocity',
        boardState[0][0].velocity === -0.5 &&
            boardState[0][0].nextLayer.velocity === -0.5
    );

    // Ratio-cycle consistency.
    let graph = analyzeRatioGraph([
        { from: 'A', to: 'B', ratio: -1 },
        { from: 'B', to: 'C', ratio: -2 },
        { from: 'A', to: 'C', ratio: 2 }
    ]);
    expect(
        'Consistent ratio cycle is accepted',
        graph.ok,
        JSON.stringify(graph.conflicts)
    );

    graph = analyzeRatioGraph([
        { from: 'A', to: 'B', ratio: -1 },
        { from: 'B', to: 'C', ratio: -2 },
        { from: 'A', to: 'C', ratio: 3 }
    ]);
    expect(
        'Inconsistent ratio cycle is rejected',
        !graph.ok,
        JSON.stringify(graph.conflicts)
    );

    // Placement must reject a ratio-cycle conflict before board mutation.
    resetBoard(1);
    placeRaw(0, 0, gear(24), 0);
    let second = analyzeGearPlacement(0, 2, gear(8), 0);
    expect('24T + 8T base mesh can be placed', second.ok, JSON.stringify(second));
    if (second.ok) {
        placeRaw(0, 2, gear(8), second.angle);
    }

    let layerPlacement = analyzeGearPlacement(0, 0, gear(8), 1);
    expect('8T layer on first axle can be placed', layerPlacement.ok, JSON.stringify(layerPlacement));
    if (layerPlacement.ok) {
        boardState[0][0].nextLayer =
            instantiatePlacedGear(gear(8), 0, 0, layerPlacement.angle);
        setAxleAngle(0, 0, layerPlacement.angle);
    }

    const conflictingPlacement = analyzeGearPlacement(0, 2, gear(24), 1);
    expect(
        'Opposing layer ratio conflict is rejected before commit',
        !conflictingPlacement.ok &&
            conflictingPlacement.reason === 'kinematic-conflict',
        JSON.stringify(conflictingPlacement)
    );
    expect(
        'Rejected ratio-conflict gear is not committed to board state',
        !boardState[0][2].nextLayer
    );

    // Validator marks the concrete conflicting edge so the UI can render it red.
    const conflictItems = collectBoardGearItems({
        beamIndex: 0,
        holeIndex: 2,
        layer: 1,
        gear: {
            ...gear(24),
            angle: getAxleAngle(0, 2)
        },
        isCandidate: true
    });
    const conflictNetwork = analyzeGearNetworkForItems(conflictItems);
    expect(
        'Ratio-cycle validator marks at least one edge as kinematic-conflict',
        !conflictNetwork.isValid &&
            conflictNetwork.connections.some(connection =>
                connection.type === 'kinematic-conflict'
            ),
        JSON.stringify(conflictNetwork.connections)
    );

    // Gear-pair matrix: integer pitch-center distances must mesh.
    const toothed = GEARS.filter(item => item.teeth > 0);
    for (let i = 0; i < toothed.length; i++) {
        for (let j = i; j < toothed.length; j++) {
            const gearA = toothed[i];
            const gearB = toothed[j];
            const idealDistance = (gearA.teeth + gearB.teeth) / 16;

            if (
                Number.isInteger(idealDistance) &&
                idealDistance >= 1 &&
                idealDistance <= 5
            ) {
                const relation = classifyGearPair(
                    { beamIndex: 0, holeIndex: 0, gear: gearA },
                    { beamIndex: 0, holeIndex: idealDistance, gear: gearB }
                );

                expect(
                    gearA.teeth + 'T + ' + gearB.teeth + 'T meshes at ' +
                        idealDistance + ' stud(s)',
                    relation.type === 'mesh',
                    JSON.stringify(relation)
                );
            } else {
                const nearestHole = Math.round(idealDistance);
                if (nearestHole >= 1 && nearestHole <= 5) {
                    const relation = classifyGearPair(
                        { beamIndex: 0, holeIndex: 0, gear: gearA },
                        { beamIndex: 0, holeIndex: nearestHole, gear: gearB }
                    );

                    expect(
                        gearA.teeth + 'T + ' + gearB.teeth +
                            'T does not falsely mesh at ' + nearestHole + ' stud(s)',
                        relation.type !== 'mesh',
                        JSON.stringify(relation)
                    );
                }
            }
        }
    }

    // --- Calculation accuracy (Dec 2026 review) ---

    function placeChecked(beamIndex, holeIndex, template, layer = 0) {
        const result = analyzeGearPlacement(beamIndex, holeIndex, template, layer);
        if (!result.ok) return result;
        applyAxleRotations(result.rotations);
        const placed = instantiatePlacedGear(template, beamIndex, holeIndex, result.angle);
        if (layer === 0) {
            boardState[beamIndex][holeIndex] = placed;
        } else {
            let current = boardState[beamIndex][holeIndex];
            while (current.nextLayer) current = current.nextLayer;
            current.nextLayer = placed;
        }
        setAxleAngle(beamIndex, holeIndex, result.angle);
        return result;
    }

    // Same velocity solve as validateAndCalculate(), without the DOM rendering.
    function solveVelocities() {
        const network = analyzeGearNetworkForItems(collectBoardGearItems());
        if (network.ratioGraph.ok) propagateMotorAxleVelocities(network.ratioGraph);
        return network;
    }

    function near(a, b, eps = 1e-9) {
        return Math.abs(a - b) <= eps;
    }

    // Motor direction must drive the whole train.
    resetBoard(1);
    placeChecked(0, 0, gear(8));
    placeChecked(0, 2, gear(24));
    motorPosition = { beamIndex: 0, holeIndex: 0 };
    motorDirection = 1;
    solveVelocities();
    expect(
        'Clockwise motor: 8T axle +1, 24T axle -1/3',
        near(getAxleVelocity(0, 0), 1) && near(getAxleVelocity(0, 2), -1 / 3),
        getAxleVelocity(0, 0) + ' / ' + getAxleVelocity(0, 2)
    );
    motorDirection = -1;
    solveVelocities();
    expect(
        'Counter-clockwise motor reverses every axle (8T -1, 24T +1/3)',
        near(getAxleVelocity(0, 0), -1) && near(getAxleVelocity(0, 2), 1 / 3),
        getAxleVelocity(0, 0) + ' / ' + getAxleVelocity(0, 2)
    );
    motorDirection = 1;

    // Compound train: 8:24 then 8:40 on a shared axle = 1:15, same direction as motor.
    resetBoard(1);
    placeChecked(0, 0, gear(8));
    placeChecked(0, 2, gear(24));
    placeChecked(0, 2, gear(8), 1);
    const bushPlacement = placeChecked(0, 5, bush());
    const fortyPlacement = placeChecked(0, 5, gear(40), 1);
    motorPosition = { beamIndex: 0, holeIndex: 0 };
    solveVelocities();
    expect(
        'Compound 8:24 x 8:40 train gives +1/15 on the output axle',
        bushPlacement.ok && fortyPlacement.ok && near(getAxleVelocity(0, 5), 1 / 15),
        'v=' + getAxleVelocity(0, 5)
    );

    // Off-grid distances that do not really mesh on stacked Technic bricks.
    function relationAt(teethA, beamB, holeB, teethB) {
        return classifyGearPair(
            { beamIndex: 0, holeIndex: 0, gear: gear(teethA) },
            { beamIndex: beamB, holeIndex: holeB, gear: gear(teethB) }
        );
    }
    expect(
        '8T over 12T on stacked bricks (1.2 vs 1.25 studs) is not a mesh',
        relationAt(8, 1, 0, 12).type !== 'mesh',
        JSON.stringify(relationAt(8, 1, 0, 12))
    );
    expect(
        '8T + 16T one hole diagonal on stacked bricks (0.5 mm too far) is not a mesh',
        relationAt(8, 1, 1, 16).type !== 'mesh',
        JSON.stringify(relationAt(8, 1, 1, 16))
    );
    expect(
        '12T + 12T one hole diagonal on stacked bricks is not a mesh',
        relationAt(12, 1, 1, 12).type !== 'mesh',
        JSON.stringify(relationAt(12, 1, 1, 12))
    );
    expect(
        '36T + 40T at 3 holes x 3 bricks (0.5 mm too close) is not a mesh',
        relationAt(36, 3, 3, 40).type !== 'mesh',
        JSON.stringify(relationAt(36, 3, 3, 40))
    );
    expect(
        '36T + 40T four bricks apart (0.4 mm too far) is not a mesh',
        relationAt(36, 4, 0, 40).type !== 'mesh',
        JSON.stringify(relationAt(36, 4, 0, 40))
    );
    expect(
        '12T + 40T at 3 holes x 1 brick (0.15 mm) still meshes',
        relationAt(12, 1, 3, 40).type === 'mesh',
        JSON.stringify(relationAt(12, 1, 3, 40))
    );
    expect(
        'Misaligned 8T + 16T is reported as a spacing problem',
        relationAt(8, 1, 1, 16).misaligned === true,
        JSON.stringify(relationAt(8, 1, 1, 16))
    );

    // Speed, torque and RPM figures.
    expect(
        'RPM uses the speed slider: 24T driven by 8T at 2x = 200 RPM',
        typeof computeAxleRpm === 'function' && near(computeAxleRpm(-1 / 3, 2), 200),
        typeof computeAxleRpm === 'function' ? computeAxleRpm(-1 / 3, 2) : 'missing'
    );
    const drivenMotion = typeof describeAxleMotion === 'function'
        ? describeAxleMotion(-1 / 3, 1)
        : null;
    expect(
        '24T from 8T: 120° per motor turn, 0.33x speed, 3x torque, counter-clockwise',
        drivenMotion && drivenMotion.driven &&
            near(drivenMotion.degreesPerMotorTurn, 120) &&
            near(drivenMotion.speedRatio, 1 / 3) &&
            near(drivenMotion.torqueRatio, 3) &&
            drivenMotion.direction === 'ccw',
        JSON.stringify(drivenMotion)
    );
    const idleMotion = typeof describeAxleMotion === 'function'
        ? describeAxleMotion(0, 1)
        : null;
    expect(
        'A gear not connected to the motor is reported as not driven (no 0x torque)',
        idleMotion && idleMotion.driven === false && idleMotion.direction === null,
        JSON.stringify(idleMotion)
    );

    const body = document.getElementById('results');
    results.forEach(result => {
        const row = document.createElement('tr');
        row.innerHTML =
            '<td class="' + (result.ok ? 'ok' : 'bad') + '">' +
                (result.ok ? 'PASS' : 'FAIL') +
            '</td>' +
            '<td>' + result.name + '</td>' +
            '<td><code></code></td>';
        row.querySelector('code').textContent = result.detail;
        body.appendChild(row);
    });

    const failed = results.filter(result => !result.ok);
    const summary = document.getElementById('summary');
    summary.textContent =
        (failed.length === 0 ? 'PASS' : 'FAIL') + ': ' +
        (results.length - failed.length) + '/' + results.length +
        ' regression checks passed.';
    summary.className = failed.length === 0 ? 'pass' : 'fail';

    if (failed.length > 0) {
        console.error('Gear regression failures:', failed);
    } else {
        console.info('Gear regression suite passed:', results.length, 'checks');
    }
})();
