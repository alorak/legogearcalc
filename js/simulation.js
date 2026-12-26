// Gear interaction, physics, side view, reports, and animation.

// --- LEGO GEAR PLACEMENT CONSTRAINTS ---
// Distances are expressed in LEGO stud units.
const BEAM_VERTICAL_SPACING_STUDS = LEGO_GEOMETRY.BRICK_HEIGHT_STUDS;
function normalizeModulo(value, period) {
    if (!Number.isFinite(value) || !Number.isFinite(period) || period <= 0) return 0;
    return ((value % period) + period) % period;
}

function circularDistance(valueA, valueB, period) {
    const delta = Math.abs(normalizeModulo(valueA - valueB, period));
    return Math.min(delta, period - delta);
}

function gearCenterPosition(item) {
    return {
        x: item.holeIndex,
        y: item.beamIndex * BEAM_VERTICAL_SPACING_STUDS
    };
}

function gearCenterDistance(itemA, itemB) {
    const a = gearCenterPosition(itemA);
    const b = gearCenterPosition(itemB);
    return Math.hypot(b.x - a.x, b.y - a.y);
}

function contactAngleDegrees(fromItem, toItem) {
    const from = gearCenterPosition(fromItem);
    const to = gearCenterPosition(toItem);
    return Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
}

function classifyGearPair(itemA, itemB) {
    const actualDistance = gearCenterDistance(itemA, itemB);
    const gearA = itemA.gear;
    const gearB = itemB.gear;

    if (gearA.type === 'bush' || gearB.type === 'bush') {
        const physicalDistance = getPhysicalRadius(gearA) + getPhysicalRadius(gearB);
        return {
            type: actualDistance < physicalDistance - COLLISION_CLEARANCE_STUDS ? 'collision' : 'independent',
            actualDistance,
            requiredDistance: physicalDistance
        };
    }

    if (!isToothedGear(gearA) || !isToothedGear(gearB)) {
        return { type: 'independent', actualDistance, requiredDistance: null };
    }

    const pitchDistance = getPitchRadius(gearA) + getPitchRadius(gearB);
    const distanceError = actualDistance - pitchDistance;

    if (Math.abs(distanceError) <= MESH_DISTANCE_TOLERANCE_STUDS) {
        return {
            type: 'mesh',
            actualDistance,
            requiredDistance: pitchDistance,
            distanceError
        };
    }

    // Teeth reach each other but the axle distance is off: closer jams the teeth,
    // farther leaves them skipping. Either way it is not a working mesh.
    if (distanceError < -MESH_DISTANCE_TOLERANCE_STUDS) {
        return {
            type: 'collision',
            misaligned: true,
            actualDistance,
            requiredDistance: pitchDistance,
            distanceError
        };
    }

    const outerDistance = getPhysicalRadius(gearA) + getPhysicalRadius(gearB);
    if (actualDistance < outerDistance - COLLISION_CLEARANCE_STUDS) {
        return {
            type: 'collision',
            misaligned: true,
            actualDistance,
            requiredDistance: pitchDistance,
            distanceError
        };
    }

    return {
        type: 'independent',
        actualDistance,
        requiredDistance: pitchDistance,
        distanceError
    };
}

function toothPhaseAtContact(item, contactAngle) {
    const pitch = getToothPitchDegrees(item.gear);
    if (!pitch) return 0;

    const angle = item.isCandidate
        ? (Number.isFinite(item.gear.angle) ? item.gear.angle : 0)
        : getAxleAngle(item.beamIndex, item.holeIndex);

    return normalizeModulo((contactAngle - angle) / pitch, 1);
}

function gearPairPhaseErrorCycles(itemA, itemB) {
    if (!isToothedGear(itemA.gear) || !isToothedGear(itemB.gear)) return 0;

    const contactAtoB = contactAngleDegrees(itemA, itemB);
    const phaseA = toothPhaseAtContact(itemA, contactAtoB);
    const phaseB = toothPhaseAtContact(itemB, contactAtoB + 180);
    const combined = normalizeModulo(phaseA + phaseB, 1);

    return circularDistance(combined, 0.5, 1);
}

function getGearAtLayer(beamIndex, holeIndex, layer) {
    let gear = boardState[beamIndex] ? boardState[beamIndex][holeIndex] : null;
    let currentLayer = 0;
    while (gear && currentLayer < layer) {
        gear = gear.nextLayer;
        currentLayer++;
    }
    return currentLayer === layer ? gear : null;
}

function collectPlacedGearsAtLayer(layer, excludedBeam = -1, excludedHole = -1) {
    const result = [];
    for (let beamIndex = 0; beamIndex < beamCount; beamIndex++) {
        if (!boardState[beamIndex]) continue;
        for (let holeIndex = 0; holeIndex < 11; holeIndex++) {
            if (beamIndex === excludedBeam && holeIndex === excludedHole) continue;
            const gear = getGearAtLayer(beamIndex, holeIndex, layer);
            if (gear) result.push({ beamIndex, holeIndex, layer, gear });
        }
    }
    return result;
}

function collectBoardGearItems(extraItem = null) {
    const result = [];

    for (let beamIndex = 0; beamIndex < beamCount; beamIndex++) {
        if (!boardState[beamIndex]) continue;

        for (let holeIndex = 0; holeIndex < 11; holeIndex++) {
            let gear = boardState[beamIndex][holeIndex];
            let layer = 0;

            while (gear) {
                result.push({
                    beamIndex,
                    holeIndex,
                    layer,
                    gear,
                    isCandidate: false
                });
                gear = gear.nextLayer;
                layer++;
            }
        }
    }

    if (extraItem) result.push(extraItem);
    return result;
}

function buildMechanicalConnections(allGears) {
    const connections = [];
    let isValid = true;
    let statusKey = 'gearsPlaced';

    for (let i = 0; i < allGears.length; i++) {
        for (let j = i + 1; j < allGears.length; j++) {
            const gearA = allGears[i];
            const gearB = allGears[j];
            if (gearA.layer !== gearB.layer) continue;

            const relation = classifyGearPair(gearA, gearB);

            if (relation.type === 'collision') {
                connections.push({
                    fromBeam: gearA.beamIndex,
                    from: gearA.holeIndex,
                    toBeam: gearB.beamIndex,
                    to: gearB.holeIndex,
                    type: 'collision',
                    layer: gearA.layer
                });
                isValid = false;
                statusKey = 'placementCollision';
                continue;
            }

            if (relation.type !== 'mesh') continue;

            const phaseError = gearPairPhaseErrorCycles(gearA, gearB);
            if (phaseError > TOOTH_PHASE_TOLERANCE_CYCLES) {
                connections.push({
                    fromBeam: gearA.beamIndex,
                    from: gearA.holeIndex,
                    toBeam: gearB.beamIndex,
                    to: gearB.holeIndex,
                    type: 'phase-conflict',
                    layer: gearA.layer
                });
                isValid = false;
                statusKey = 'placementPhaseConflict';
                continue;
            }

            connections.push({
                fromBeam: gearA.beamIndex,
                from: gearA.holeIndex,
                toBeam: gearB.beamIndex,
                to: gearB.holeIndex,
                type: 'valid',
                layer: gearA.layer,
                ratio: -(gearA.gear.teeth / gearB.gear.teeth)
            });
        }
    }

    return { connections, isValid, statusKey };
}

function markKinematicConflictConnections(ratioGraph) {
    if (!ratioGraph || ratioGraph.ok) return;

    const conflictConnections = new Set();
    ratioGraph.conflicts.forEach(conflict => {
        const connection = conflict &&
            conflict.source &&
            conflict.source.connection;
        if (connection) conflictConnections.add(connection);
    });

    conflictConnections.forEach(connection => {
        connection.type = 'kinematic-conflict';
    });
}

function analyzeGearNetworkForItems(allGears) {
    const mechanical = buildMechanicalConnections(allGears);
    const ratioGraph = analyzeRatioGraph(buildAxleRatioEdges(mechanical.connections));

    if (!ratioGraph.ok) {
        markKinematicConflictConnections(ratioGraph);
        mechanical.isValid = false;
        mechanical.statusKey = 'kinematicConflict';
    }

    return {
        connections: mechanical.connections,
        isValid: mechanical.isValid,
        statusKey: mechanical.statusKey,
        ratioGraph
    };
}

function signedCircularDelta(target, value, period) {
    let delta = normalizeModulo(target - value, period);
    if (delta > period / 2) delta -= period;
    return delta;
}

function circularMeanAngle(angles, period) {
    const radians = angles.map(angle => (angle / period) * Math.PI * 2);
    const x = radians.reduce((sum, angle) => sum + Math.cos(angle), 0);
    const y = radians.reduce((sum, angle) => sum + Math.sin(angle), 0);
    if (Math.hypot(x, y) < 1e-6) return null;
    return normalizeModulo(Math.atan2(y, x) / (Math.PI * 2) * period, period);
}

// Connected axle groups of the current board. Every group can be turned as a whole
// (kinematically, along its gear ratios) without breaking any mesh inside it.
function getBoardAxleComponents() {
    const graph = analyzeGearNetworkForItems(collectBoardGearItems()).ratioGraph;
    return {
        componentOf(key) {
            return graph.componentByNode.has(key) ? `c${graph.componentByNode.get(key)}` : `solo:${key}`;
        },
        potentialOf(key) {
            return graph.potentials.has(key) ? graph.potentials.get(key) : 1;
        },
        membersOf(component, anchorKey) {
            if (component.startsWith('solo:')) return [anchorKey];
            const members = [];
            graph.componentByNode.forEach((value, key) => {
                if (`c${value}` === component) members.push(key);
            });
            return members;
        }
    };
}

function solveCandidateGearAngle(candidate, meshNeighbors) {
    if (!isToothedGear(candidate.gear)) {
        return { ok: true, angle: 0, rotations: [] };
    }

    const pitch = getToothPitchDegrees(candidate.gear);
    const tolerance = pitch * TOOTH_PHASE_TOLERANCE_CYCLES;
    const stackHead = boardState[candidate.beamIndex]
        ? boardState[candidate.beamIndex][candidate.holeIndex]
        : null;
    const axleAngle = stackHead ? getAxleAngle(candidate.beamIndex, candidate.holeIndex) : null;

    if (meshNeighbors.length === 0) {
        return { ok: true, angle: axleAngle !== null ? axleAngle : 0, rotations: [] };
    }

    const components = getBoardAxleComponents();
    const candidateComponent = axleAngle !== null
        ? components.componentOf(axleKey(candidate.beamIndex, candidate.holeIndex))
        : null;

    // Group the candidate angles each neighbor asks for by the neighbor's axle group.
    const groups = new Map();
    meshNeighbors.forEach(neighbor => {
        const candidateToNeighbor = contactAngleDegrees(candidate, neighbor);
        const neighborPhase = toothPhaseAtContact(neighbor, candidateToNeighbor + 180);
        const targetCandidatePhase = normalizeModulo(0.5 - neighborPhase, 1);
        const requested = normalizeModulo(candidateToNeighbor - targetCandidatePhase * pitch, pitch);
        const key = axleKey(neighbor.beamIndex, neighbor.holeIndex);
        const component = components.componentOf(key);
        if (!groups.has(component)) groups.set(component, []);
        groups.get(component).push({ neighbor, key, requested });
    });

    // Inside one group the requests move together, so they must already agree.
    const groupMeans = new Map();
    for (const [component, entries] of groups.entries()) {
        const mean = circularMeanAngle(entries.map(entry => entry.requested), pitch);
        if (mean === null || entries.some(entry => circularDistance(entry.requested, mean, pitch) > tolerance)) {
            return { ok: false, reason: 'phase-conflict' };
        }
        groupMeans.set(component, mean);
    }

    let targetAngle;
    if (axleAngle !== null) {
        // The gear sits on an existing axle: it takes that axle's angle. Neighbors that are
        // rigidly linked to this axle must already fit; every other group is turned to fit.
        targetAngle = axleAngle;
        if (groupMeans.has(candidateComponent) &&
            circularDistance(groupMeans.get(candidateComponent), normalizeModulo(axleAngle, pitch), pitch) > tolerance) {
            return { ok: false, reason: 'phase-conflict' };
        }
    } else {
        targetAngle = groupMeans.values().next().value;
    }

    const rotations = [];
    for (const [component, entries] of groups.entries()) {
        if (component === candidateComponent) continue;
        const shift = signedCircularDelta(targetAngle, groupMeans.get(component), pitch);
        if (Math.abs(shift) < 1e-9) continue;

        // Turning the anchor axle by delta moves the angle it asks of the candidate by
        // -delta * T_neighbor / T_candidate.
        const anchor = entries[0];
        const anchorDelta = -shift * candidate.gear.teeth / anchor.neighbor.gear.teeth;
        const anchorPotential = components.potentialOf(anchor.key);
        components.membersOf(component, anchor.key).forEach(key => {
            const [beamIndex, holeIndex] = key.split('_').map(Number);
            rotations.push({
                beamIndex,
                holeIndex,
                delta: anchorDelta * components.potentialOf(key) / anchorPotential
            });
        });
    }

    return { ok: true, angle: targetAngle, rotations };
}

function applyAxleRotations(rotations) {
    (rotations || []).forEach(rotation => {
        setAxleAngle(
            rotation.beamIndex,
            rotation.holeIndex,
            getAxleAngle(rotation.beamIndex, rotation.holeIndex) + rotation.delta
        );
    });
}

function analyzeGearPlacement(beamIndex, holeIndex, gearTemplate, layer = 0) {
    const candidateGear = {
        ...gearTemplate,
        angle: 0
    };
    const candidate = { beamIndex, holeIndex, layer, gear: candidateGear, isCandidate: true };
    const neighbors = collectPlacedGearsAtLayer(layer, beamIndex, holeIndex);
    const meshNeighbors = [];

    for (const neighbor of neighbors) {
        const relation = classifyGearPair(candidate, neighbor);
        if (relation.type === 'collision') {
            return {
                ok: false,
                reason: relation.misaligned ? 'misaligned-mesh' : 'collision',
                neighbor,
                relation
            };
        }
        if (relation.type === 'mesh') {
            meshNeighbors.push(neighbor);
        }
    }

    const angleResult = solveCandidateGearAngle(candidate, meshNeighbors);
    if (!angleResult.ok) return angleResult;

    candidateGear.angle = Number.isFinite(angleResult.angle) ? angleResult.angle : 0;

    // Preview the turned neighbor groups, verify, then restore the board untouched.
    const savedAngles = angleResult.rotations.map(rotation => ({
        ...rotation,
        angle: getAxleAngle(rotation.beamIndex, rotation.holeIndex)
    }));
    applyAxleRotations(angleResult.rotations);

    const phaseConflict = meshNeighbors.some(neighbor =>
        gearPairPhaseErrorCycles(candidate, neighbor) > TOOTH_PHASE_TOLERANCE_CYCLES
    );
    const previewNetwork = analyzeGearNetworkForItems(
        collectBoardGearItems(candidate)
    );

    savedAngles.forEach(saved => setAxleAngle(saved.beamIndex, saved.holeIndex, saved.angle));

    if (phaseConflict) {
        return { ok: false, reason: 'phase-conflict' };
    }
    if (!previewNetwork.ratioGraph.ok) {
        return {
            ok: false,
            reason: 'kinematic-conflict',
            ratioGraph: previewNetwork.ratioGraph
        };
    }
    const touchesCandidate = connection =>
        connection.layer === layer &&
        ((connection.fromBeam === beamIndex && connection.from === holeIndex) ||
            (connection.toBeam === beamIndex && connection.to === holeIndex));
    if (previewNetwork.connections.some(connection =>
        connection.type !== 'valid' && touchesCandidate(connection))) {
        return { ok: false, reason: 'phase-conflict' };
    }

    return {
        ok: true,
        angle: candidateGear.angle,
        rotations: angleResult.rotations,
        meshNeighbors
    };
}

function showPlacementRejection(result) {
    let messageKey = 'placementCollision';

    if (result && result.reason === 'phase-conflict') {
        messageKey = 'placementPhaseConflict';
    } else if (result && result.reason === 'kinematic-conflict') {
        messageKey = 'kinematicConflict';
    } else if (result && result.reason === 'misaligned-mesh' && result.relation) {
        const relation = result.relation;
        const errorMm = Math.abs(relation.distanceError) * LEGO_GEOMETRY.STUD_PITCH_MM;
        const key = relation.distanceError < 0 ? 'placementMeshTooClose' : 'placementMeshTooFar';
        showModal(
            t(key,
                (relation.actualDistance * LEGO_GEOMETRY.STUD_PITCH_MM).toFixed(1),
                (relation.requiredDistance * LEGO_GEOMETRY.STUD_PITCH_MM).toFixed(1),
                errorMm.toFixed(1)),
            t('cannotPlacePart')
        );
        return;
    }

    showModal(t(messageKey), t('cannotPlacePart'));
}

function instantiatePlacedGear(gearTemplate, beamIndex, holeIndex, angle) {
    return {
        ...JSON.parse(JSON.stringify(gearTemplate)),
        angle: Number.isFinite(angle) ? angle : getAxleAngle(beamIndex, holeIndex),
        velocity: getAxleVelocity(beamIndex, holeIndex),
        beamIndex,
        holeIndex,
        pointers: gearTemplate.pointers ? [...gearTemplate.pointers] : undefined
    };
}

// --- INTERACTION ---

        function handleHoleClick(beamIndex, holeIndex) {
            if (motorMode) {
                motorPosition = { beamIndex, holeIndex };
                motorMode = false;

                const btn = document.getElementById('motorModeBtn');
                btn.classList.remove('active');
                btn.innerHTML = MOTOR_BUTTON_HTML;

                renderBeam();
                updateMotorInfoPanel();
                updateStatus(`Motor Kiriş ${beamIndex + 1}, Delik ${holeIndex + 1}'e yerleştirildi.`);
                return;
            }

            if (deleteMode) {
                if (motorPosition && motorPosition.beamIndex === beamIndex && motorPosition.holeIndex === holeIndex) {
                    motorPosition = null;
                    renderBeam();
                    updateMotorInfoPanel();
                    updateStatus('Motor kaldırıldı.');
                    return;
                }

                if (boardState[beamIndex][holeIndex] !== null) {
                    const gear = boardState[beamIndex][holeIndex];
                    if (gear.nextLayer) {
                        let current = gear;
                        while (current.nextLayer && current.nextLayer.nextLayer) {
                            current = current.nextLayer;
                        }
                        current.nextLayer = null;
                        updateStatus(t('layerRemoved'));
                    } else {
                        boardState[beamIndex][holeIndex] = null;
                        updateStatus(t('gearRemoved', gear.teeth));
                    }
                    renderBeam();
                } else {
                    updateStatus(t('noGearToRemove'));
                }
                return;
            }

            if (toothMode) {
                const template = { type: 'tooth', teeth: 1, color: '#FF7F00', radius: 0.5 };
                addGear(beamIndex, holeIndex, template);
                return;
            }

            if (selectedGearIndex === null) {
                updateStatus(t('selectGearFirst'), true);
                return;
            }

            const template = GEARS[selectedGearIndex];
            const existing = boardState[beamIndex][holeIndex];

            if (existing !== null) {
                let current = existing;
                let layerCount = 1;
                while (current.nextLayer) {
                    current = current.nextLayer;
                    layerCount++;
                }

                if (layerCount >= 2) {
                    showModal(t('maxGearLayers'), t('cannotPlacePart'));
                    return;
                }

                const placement = analyzeGearPlacement(beamIndex, holeIndex, template, layerCount);
                if (!placement.ok) {
                    showPlacementRejection(placement);
                    return;
                }

                applyAxleRotations(placement.rotations);
                current.nextLayer = instantiatePlacedGear(
                    template,
                    beamIndex,
                    holeIndex,
                    placement.angle
                );
                setAxleAngle(beamIndex, holeIndex, placement.angle);

                renderBeam();
                updateStatus(t('layerAdded'));
                return;
            }

            addGear(beamIndex, holeIndex, template);
        }

        function addGear(beamIndex, holeIndex, gearTemplate) {
            const existingGear = boardState[beamIndex][holeIndex];

            if (gearTemplate.type === 'tooth') {
                if (!existingGear) {
                    showModal(t('toothNeedsGear'), t('cannotPlacePart'));
                    return false;
                }

                if (!existingGear.pointers) existingGear.pointers = [];
                if (!existingGear.pointers.includes(currentPointerAngle)) {
                    existingGear.pointers.push(currentPointerAngle);
                    renderBeam();
                }
                return true;
            }

            const placement = analyzeGearPlacement(beamIndex, holeIndex, gearTemplate, 0);
            if (!placement.ok) {
                showPlacementRejection(placement);
                return false;
            }

            applyAxleRotations(placement.rotations);
            boardState[beamIndex][holeIndex] = instantiatePlacedGear(
                gearTemplate,
                beamIndex,
                holeIndex,
                placement.angle
            );
            setAxleAngle(beamIndex, holeIndex, placement.angle);

            renderBeam();
            return true;
        }

        function removeGear(beamIndex, holeIndex) {
            const gear = boardState[beamIndex][holeIndex];
            if (gear) {
                if (gear.nextLayer) {
                    let current = gear;
                    while (current.nextLayer && current.nextLayer.nextLayer) {
                        current = current.nextLayer;
                    }
                    current.nextLayer = null;
                } else {
                    boardState[beamIndex][holeIndex] = null;
                }
            }
            renderBeam();
            validateAndCalculate();
        }

        // --- PHYSICS & LOGIC ---

        function axleKey(beamIndex, holeIndex) {
            return `${beamIndex}_${holeIndex}`;
        }

        function buildAxleRatioEdges(connections) {
            return connections
                .filter(connection => connection.type === 'valid' && Number.isFinite(connection.ratio))
                .map(connection => ({
                    from: axleKey(connection.fromBeam, connection.from),
                    to: axleKey(connection.toBeam, connection.to),
                    ratio: connection.ratio,
                    connection
                }));
        }

        function analyzeRatioGraph(edges, tolerance = 1e-7) {
            const adjacency = new Map();
            const addEdge = (from, to, ratio, source) => {
                if (!adjacency.has(from)) adjacency.set(from, []);
                adjacency.get(from).push({ to, ratio, source });
            };

            edges.forEach(edge => {
                addEdge(edge.from, edge.to, edge.ratio, edge);
                addEdge(edge.to, edge.from, 1 / edge.ratio, edge);
            });

            const potentials = new Map();
            const componentByNode = new Map();
            const conflicts = [];
            let componentId = 0;

            for (const root of adjacency.keys()) {
                if (potentials.has(root)) continue;
                componentId++;
                potentials.set(root, 1);
                componentByNode.set(root, componentId);

                const queue = [root];
                let head = 0;
                while (head < queue.length) {
                    const current = queue[head++];
                    const currentPotential = potentials.get(current);

                    for (const edge of adjacency.get(current) || []) {
                        const expected = currentPotential * edge.ratio;
                        if (!potentials.has(edge.to)) {
                            potentials.set(edge.to, expected);
                            componentByNode.set(edge.to, componentId);
                            queue.push(edge.to);
                            continue;
                        }

                        const existing = potentials.get(edge.to);
                        const scale = Math.max(1, Math.abs(existing), Math.abs(expected));
                        if (Math.abs(existing - expected) > tolerance * scale) {
                            conflicts.push({
                                from: current,
                                to: edge.to,
                                existing,
                                expected,
                                source: edge.source
                            });
                        }
                    }
                }
            }

            return {
                ok: conflicts.length === 0,
                potentials,
                componentByNode,
                conflicts,
                adjacency
            };
        }

        function populateGearConnectionsMap(connections) {
            gearConnectionsMap = {};
            connections
                .filter(connection => connection.type === 'valid' && Number.isFinite(connection.ratio))
                .forEach(connection => {
                    const keyA = axleKey(connection.fromBeam, connection.from);
                    const keyB = axleKey(connection.toBeam, connection.to);
                    if (!gearConnectionsMap[keyA]) gearConnectionsMap[keyA] = [];
                    if (!gearConnectionsMap[keyB]) gearConnectionsMap[keyB] = [];

                    if (!gearConnectionsMap[keyA].find(item => item.k === keyB && item.layer === connection.layer)) {
                        gearConnectionsMap[keyA].push({
                            k: keyB,
                            b: connection.toBeam,
                            h: connection.to,
                            ratio: connection.ratio,
                            layer: connection.layer
                        });
                    }
                    if (!gearConnectionsMap[keyB].find(item => item.k === keyA && item.layer === connection.layer)) {
                        gearConnectionsMap[keyB].push({
                            k: keyA,
                            b: connection.fromBeam,
                            h: connection.from,
                            ratio: 1 / connection.ratio,
                            layer: connection.layer
                        });
                    }
                });
        }

        function propagateMotorAxleVelocities(graphAnalysis) {
            resetAllAxleVelocities();
            if (!motorPosition) return;

            // Positive velocity = clockwise on screen.
            const direction = motorDirection === -1 ? -1 : 1;
            const rootKey = axleKey(motorPosition.beamIndex, motorPosition.holeIndex);
            const rootPotential = graphAnalysis.potentials.get(rootKey);

            // A motor on an isolated axle still drives that axle.
            if (rootPotential === undefined) {
                setAxleVelocity(motorPosition.beamIndex, motorPosition.holeIndex, direction);
                return;
            }

            const rootComponent = graphAnalysis.componentByNode.get(rootKey);
            for (const [key, potential] of graphAnalysis.potentials.entries()) {
                if (graphAnalysis.componentByNode.get(key) !== rootComponent) continue;
                const [beamIndex, holeIndex] = key.split('_').map(Number);
                setAxleVelocity(beamIndex, holeIndex, direction * potential / rootPotential);
            }
        }

        // RPM of an axle for a relative velocity (motor axle = ±1) and the speed slider value.
        function computeAxleRpm(velocity, speedMultiplier = 1) {
            if (!Number.isFinite(velocity) || !Number.isFinite(speedMultiplier)) return 0;
            return Math.abs(velocity) * speedMultiplier * MOTOR_BASE_RPM;
        }

        function getSpeedMultiplier() {
            const slider = typeof document !== 'undefined' ? document.getElementById('speedSlider') : null;
            const value = slider ? parseFloat(slider.value) : 1;
            return Number.isFinite(value) && value > 0 ? value : 1;
        }

        // Speed, torque and direction of an axle relative to the motor axle (ideal, lossless gears).
        function describeAxleMotion(velocity, motorVelocity) {
            const base = Math.abs(motorVelocity);
            if (!(base > 1e-9) || !Number.isFinite(velocity) || Math.abs(velocity) <= 1e-9) {
                return { driven: false, speedRatio: 0, torqueRatio: null, degreesPerMotorTurn: 0, direction: null };
            }
            const speedRatio = Math.abs(velocity) / base;
            return {
                driven: true,
                speedRatio,
                torqueRatio: 1 / speedRatio,
                degreesPerMotorTurn: 360 * speedRatio,
                direction: velocity > 0 ? 'cw' : 'ccw'
            };
        }

        function validateAndCalculate() {
            gearConnectionsMap = {};

            const allGears = collectBoardGearItems();
            const network = analyzeGearNetworkForItems(allGears);
            const { connections, ratioGraph } = network;
            const isValid = network.isValid;
            const statusMsg = t(network.statusKey);

            if (!ratioGraph.ok) {
                gearConnectionsMap = {};
                resetAllAxleVelocities();
            } else {
                populateGearConnectionsMap(connections);
                propagateMotorAxleVelocities(ratioGraph);
            }

            renderConnections(connections);

            if (allGears.length === 0) {
                updateStatus('Simülasyon hazır.', false);
            } else if (!isValid) {
                updateStatus(statusMsg, true);
            } else if (connections.some(connection => connection.type === 'valid')) {
                updateStatus('✅ Bağlantı aktif. Mesh hesabı yapıldı.');
            } else {
                updateStatus(t('gearsIndependent'));
            }

            renderSimulationStats();
            renderSideView();

            return { isValid, connections, ratioGraph };
        }

        // Global State for Beam Tab (For Side View Only)
        // activeBeamIndex is defined above

        function switchBeam(index) {
            activeBeamIndex = index;
            renderSideView();
        }

        function renderSideView() {
            const container = document.getElementById('sideViewContainer');
            if (!container) return;

            // Visual constants derived from the same LEGO plan geometry used by the solver.
            const scale = LEGO_GEOMETRY.SIDE_VIEW_SCALE;
            const studSize = STUD_SPACING * scale;
            const beamHeight = LEGO_GEOMETRY.BEAM_HEIGHT_PX * scale;
            const gearHeight = 18; // Profile thickness; independent from plan-view pitch geometry.
            const layerGap = 2;

            // Motor Dimensions
            const motorWidth = 50;
            const motorHeight = 40;
            const motorGap = 4;

            // 1. Generate HTML Tabs
            let tabsHtml = '<div style="display:flex; gap:0; margin-bottom:10px; flex-wrap:wrap; border-bottom:1px solid #e2e8f0;">';
            for (let i = 0; i < beamCount; i++) {
                const isActive = i === activeBeamIndex;
                // Add border radius only to first and last items for a "group" look
                let borderRadius = '0';
                if (i === 0) borderRadius = '6px 0 0 6px';
                if (i === beamCount - 1) borderRadius = '0 6px 6px 0';
                if (beamCount === 1) borderRadius = '6px';

                tabsHtml += `<button onclick="switchBeam(${i})" style="
                    padding: 4px 8px; 
                    border:1px solid ${isActive ? '#0066cc' : '#e2e8f0'}; 
                    /* Prevent double borders if not active, active brings its own full border */
                    margin-right: -1px; 
                    background:${isActive ? '#0066cc' : '#f8fafc'}; 
                    color:${isActive ? '#ffffff' : '#64748b'}; 
                    border-radius: ${borderRadius}; 
                    cursor:pointer; 
                    font-size: 0.8rem;
                    font-weight: 500;
                    min-width: 32px;
                    text-align: center;
                    transition: all 0.1s;
                    z-index: ${isActive ? 10 : 1}; /* Active on top */
                    position: relative;
                ">
                    K${i + 1}
                </button>`;
            }
            tabsHtml += '</div>';

            // 2. Determine Geometry (Dynamic Width)
            let maxLeftSide = 0;
            let maxRightSide = 0;
            const beamPixelWidth = 12 * studSize; // 12 studs wide

            const b = activeBeamIndex; // Focus only on active beam
            if (boardState[b]) {
                for (let h = 0; h < 11; h++) {
                    if (boardState[b][h]) {
                        const gear = boardState[b][h];
                        let current = gear;
                        while (current) {
                            const gearRadiusPx = getPhysicalRadius(current) * STUD_SPACING * scale;
                            // Axle h is between stud h and stud h+1
                            const centerPos = (h * studSize) + studSize;

                            const leftEdge = centerPos - gearRadiusPx;
                            if (leftEdge < 0) maxLeftSide = Math.max(maxLeftSide, Math.abs(leftEdge));

                            const rightEdge = centerPos + gearRadiusPx;
                            if (rightEdge > beamPixelWidth) maxRightSide = Math.max(maxRightSide, rightEdge - beamPixelWidth);

                            current = current.nextLayer;
                        }
                    }
                }
            }

            const paddingLeft = 20 + maxLeftSide;
            const paddingRight = 20 + maxRightSide;

            // Height Calculation (Motor + Beam + Gear Layers)
            // Need to calculate max layer depth for this beam
            let maxLayers = 1;
            if (boardState[b]) {
                for (let h = 0; h < 11; h++) {
                    let l = 0;
                    let g = boardState[b][h];
                    while (g) { l++; g = g.nextLayer; }
                    if (l > maxLayers) maxLayers = l;
                }
            }
            // Height = Motor (Top) + Beam + Layers (Bottom)
            // Motor is above beam. Layers are below beam.
            const svgHeight = motorHeight + 10 + beamHeight + (maxLayers * (gearHeight + layerGap)) + 20;
            const svgWidth = beamPixelWidth + paddingLeft + paddingRight;

            let svgContent = `<svg width="100%" height="${svgHeight}" viewBox="0 0 ${svgWidth} ${svgHeight}" style="overflow:visible;" preserveAspectRatio="xMidYMid meet">`;

            // Draw SINGLE Beam (Active) - Always at Y=0 relative to content
            // Start Y logic: Allow space for Motor on top
            const startY = motorHeight + 10;
            const beamY = startY;
            const gearY = startY + beamHeight + layerGap;

            const colorMap = {
                'blue': '#0056b3', 'red': '#c91a09', 'yellow': '#f59e0b',
                'green': '#16a34a', 'white': '#e2e8f0', 'black': '#1e293b'
            };
            const bColor = colorMap[beamColor] || '#0056b3';

            // 0. CHECK & DRAW MOTOR (Top)
            if (motorPosition && motorPosition.beamIndex === b) {
                const h = motorPosition.holeIndex;
                // Axle position: between stud h and h+1 (centered)
                const centerX = paddingLeft + (h * studSize) + studSize;
                const mY = beamY - motorGap - motorHeight;

                // Motor Axle
                svgContent += `<rect x="${centerX - 3}" y="${mY + motorHeight}" width="6" height="${motorGap + 5}" fill="#facc15" stroke="#ca8a04" stroke-width="0.5" rx="1"/>`;

                // Motor Body
                svgContent += `
                    <rect x="${centerX - motorWidth / 2}" y="${mY}" width="${motorWidth}" height="${motorHeight}" rx="4" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>
                    <rect x="${centerX - motorWidth / 2}" y="${mY + motorHeight - 12}" width="${motorWidth}" height="12" rx="2" fill="#0ea5e9" stroke="#0284c7" stroke-width="1" clip-path="inset(0 0 2px 0)"/>
                    <circle cx="${centerX - 12}" cy="${mY + 10}" r="3" fill="#e2e8f0"/>
                    <circle cx="${centerX + 12}" cy="${mY + 10}" r="3" fill="#e2e8f0"/>
                `;
            }

            // 1. Draw Axles (11 axles, positioned between studs)
            if (boardState[b]) {
                for (let h = 0; h < 11; h++) {
                    const gear = boardState[b][h];
                    if (gear) {
                        let layerCount = 0;
                        let current = gear;
                        while (current) { layerCount++; current = current.nextLayer; }

                        const totalHeight = layerCount * (gearHeight + layerGap);
                        // Axle h is between stud h and stud h+1
                        const centerX = paddingLeft + (h * studSize) + studSize;
                        // Standard Axle -> Red
                        svgContent += `<rect x="${centerX - 3}" y="${beamY + beamHeight}" width="6" height="${totalHeight}" fill="#dc2626" stroke="#991b1b" stroke-width="0.5" rx="1"/>`;
                    }
                }
            }

            // 2. Draw Beam (width = 12 studs)
            const beamPixelWidthFull = 12 * studSize;
            svgContent += `<rect x="${paddingLeft}" y="${beamY}" width="${beamPixelWidthFull}" height="${beamHeight}" rx="2" fill="${bColor}" stroke="rgba(0,0,0,0.3)" stroke-width="1"/>`;

            // 3. Draw 12 Studs (on top of beam surface)
            const studRadius = studSize / 2 - 4;
            for (let s = 0; s < 12; s++) {
                const sx = paddingLeft + s * studSize + studSize / 2;
                const sy = beamY + beamHeight / 2; // Centered vertically in the beam
                svgContent += `
                    <circle cx="${sx}" cy="${sy}" r="${studRadius}" fill="${bColor}" stroke="rgba(255,255,255,0.3)" stroke-width="1"/>
                `;
            }

            // 4. (Axle Holes removed as per request)

            // 5. Draw Gears (positioned at axle centers)
            if (boardState[b]) {
                for (let h = 0; h < 11; h++) {
                    const gear = boardState[b][h];
                    if (gear) {
                        let current = gear;
                        let layerIdx = 0;

                        while (current) {
                            const currentGearY = gearY + (layerIdx * (gearHeight + layerGap));
                            // Gear center is at axle position (between stud h and h+1)
                            const centerX = paddingLeft + (h * studSize) + studSize;
                            const diameter = getPhysicalRadius(current) * 2 * STUD_SPACING * scale;
                            const gColor = current.color;
                            const dColor = adjustColor(gColor, -20);

                            // Gear Body
                            svgContent += `<rect x="${centerX - diameter / 2}" y="${currentGearY}" width="${diameter}" height="${gearHeight}" rx="2" fill="${gColor}" stroke="${dColor}" stroke-width="1"/>`;

                            // Teeth detail
                            const toothSpacing = 4;
                            const numStripes = Math.floor(diameter / toothSpacing);
                            for (let t = 1; t < numStripes; t++) {
                                svgContent += `<line x1="${centerX - diameter / 2 + t * toothSpacing}" y1="${currentGearY}" x2="${centerX - diameter / 2 + t * toothSpacing}" y2="${currentGearY + gearHeight}" stroke="${dColor}" stroke-width="0.5" opacity="0.6"/>`;
                            }

                            // Draw Pointer (Tooth) if exists or if gear type is tooth
                            if (current.type === 'tooth' || (current.pointers && current.pointers.length > 0) || current.hasPointer) {
                                const ptrHeight = 15;
                                const ptrY = currentGearY + gearHeight;
                                // Draw Orange Pointer Triangle pointing down/outward
                                svgContent += `
                                    <polygon points="${centerX},${ptrY + ptrHeight} ${centerX - 4},${ptrY} ${centerX + 4},${ptrY}" 
                                             fill="#FF7F00" stroke="#9a3412" stroke-width="1"/>
                                `;
                            }
                            current = current.nextLayer;
                            layerIdx++;
                        }
                    }
                }
            }

            svgContent += `</svg>`;
            container.innerHTML = tabsHtml + svgContent;
        }


        function renderConnections(connections) {
            for (let beamIndex = 0; beamIndex < beamCount; beamIndex++) {
                const layer = document.getElementById(`connectionLayer_${beamIndex}`);
                if (layer) layer.innerHTML = '';
            }

            document.querySelectorAll('.beam-hole').forEach(hole => {
                hole.classList.remove('invalid', 'mesh-connected');
            });

            const markHole = (beamIndex, holeIndex, isError) => {
                const hole = document.querySelector(
                    `.beam-hole[data-beam-index="${beamIndex}"][data-hole-index="${holeIndex}"]`
                );
                if (!hole) return;
                hole.classList.toggle('invalid', isError);
                if (!isError) hole.classList.add('mesh-connected');
            };

            connections.forEach(connection => {
                const isError = connection.type !== 'valid';
                markHole(connection.fromBeam, connection.from, isError);
                markHole(connection.toBeam, connection.to, isError);

                // Horizontal connections can be drawn inside one beam. Cross-beam/diagonal
                // constraints are represented by the endpoint states to avoid a misleading line.
                if (connection.fromBeam !== connection.toBeam) return;

                const beamIndex = connection.fromBeam;
                const layer = document.getElementById(`connectionLayer_${beamIndex}`);
                if (!layer) return;

                const firstHole = Math.min(connection.from, connection.to);
                const holeDelta = Math.abs(connection.to - connection.from);
                const startX = AXLE_CENTER_X0_PX + firstHole * STUD_SPACING;
                const width = holeDelta * STUD_SPACING;

                const indicator = document.createElement('div');
                indicator.className = `connection-indicator${isError ? ' error' : ''}`;
                indicator.style.left = `${startX}px`;
                indicator.style.width = `${width}px`;
                layer.appendChild(indicator);
            });
        }

        // --- ANIMATION ENGINE ---

        function toggleSimulation() {
            if (isRunning) {
                stopSimulation();
            } else {
                startSimulation();
            }
        }

        // --- MODAL FUNCTIONS ---
        function showModal(message, title = "Uyarı") {
            const modal = document.getElementById('warningModal');
            document.getElementById('modalTitle').textContent = title;
            document.getElementById('modalMessage').textContent = message;
            modal.classList.add('active');
        }

        function closeModal(event) {
            // Close if clicked on overlay or close button
            if (!event || event.target.id === 'warningModal' || event.target.classList.contains('modal-btn')) {
                document.getElementById('warningModal').classList.remove('active');
            }
        }

        // Run one full turn (360°) of the motor and generate report
        function runOneTurn() {
            // Check if motor is placed
            if (!motorPosition) {
                showModal(t('motorMissingMsg'), t('motorMissing'));
                return;
            }

            // Validate connections
            const { isValid, connections } = validateAndCalculate();
            if (!isValid) {
                showModal(t('conflictGears'), t('error'));
                return;
            }

            // Collect all gears with their calculated velocities
            const allGears = [];
            for (let beamIdx = 0; beamIdx < beamCount; beamIdx++) {
                if (boardState[beamIdx]) {
                    for (let holeIdx = 0; holeIdx < 11; holeIdx++) {
                        let g = boardState[beamIdx][holeIdx];
                        const isMotorAxle = motorPosition &&
                            motorPosition.beamIndex === beamIdx &&
                            motorPosition.holeIndex === holeIdx;
                        const axleVelocity = getAxleVelocity(beamIdx, holeIdx);

                        let layer = 0;
                        while (g) {
                            if (g.type !== 'bush') {
                                allGears.push({
                                    beamIndex: beamIdx,
                                    holeIndex: holeIdx,
                                    gear: g,
                                    layer,
                                    isMotorAxle,
                                    velocity: axleVelocity
                                });
                            }
                            g = g.nextLayer;
                            layer++;
                        }
                    }
                }
            }

            if (allGears.length === 0) {
                showModal(t('noGearsMsg'), t('noGears'));
                return;
            }

            // Report figures are relative to the motor axle, not a specific gear layer.
            const motorAxleVelocity = getAxleVelocity(motorPosition.beamIndex, motorPosition.holeIndex);
            const speedMultiplier = getSpeedMultiplier();
            const cell = 'padding: 6px; border: 1px solid #e2e8f0; text-align: center;';
            const headCell = 'padding: 8px; border: 1px solid #ccc;';

            let reportHtml = `
                <div style="text-align: left; max-height: 400px; overflow-y: auto;">
                    <table style="width: 100%; border-collapse: collapse; font-size: 0.85rem;">
                        <thead>
                            <tr style="background: #0066cc; color: white;">
                                <th style="${headCell}">${t('gear')}</th>
                                <th style="${headCell}">${t('reportPosition')}</th>
                                <th style="${headCell}">${t('reportTurn')}</th>
                                <th style="${headCell}">${t('reportSpeed')}</th>
                                <th style="${headCell}">${t('reportTorque')}</th>
                            </tr>
                        </thead>
                        <tbody>
            `;

            allGears.forEach(item => {
                const motion = describeAxleMotion(item.velocity, motorAxleVelocity);
                const isMotorClass = item.isMotorAxle ? 'background: #fef3c7;' : '';
                const arrow = motion.direction === 'cw' ? '↻' : '↺';
                const turnCell = motion.driven
                    ? `${arrow} ${motion.degreesPerMotorTurn.toFixed(1)}°`
                    : `<span style="color:#94a3b8;">${t('notDriven')}</span>`;
                const speedCell = motion.driven
                    ? `${motion.speedRatio.toFixed(2)}x<br><span style="color:#64748b; font-size:0.85em;">${Math.round(computeAxleRpm(item.velocity, speedMultiplier))} RPM</span>`
                    : '—';
                const torqueCell = motion.driven ? `${motion.torqueRatio.toFixed(2)}x` : '—';

                reportHtml += `
                    <tr style="${isMotorClass}">
                        <td style="${cell}">
                            <span style="display: inline-block; width: 12px; height: 12px; background: ${item.gear.color}; border-radius: 50%; margin-right: 4px;"></span>
                            ${item.gear.teeth}T ${item.isMotorAxle ? '⚡' : ''}
                        </td>
                        <td style="${cell}">
                            K${item.beamIndex + 1} D${item.holeIndex + 1}${item.layer > 0 ? ' L' + (item.layer + 1) : ''}
                        </td>
                        <td style="${cell}">${turnCell}</td>
                        <td style="${cell}">${speedCell}</td>
                        <td style="${cell}">${torqueCell}</td>
                    </tr>
                `;
            });

            reportHtml += `
                        </tbody>
                    </table>
                    <div style="margin-top: 15px; padding: 10px; background: #f0f9ff; border-radius: 8px; font-size: 0.8rem; color: #0369a1;">
                        <strong>📊 ${t('reportSummaryTitle')}</strong><br>
                        ${t('reportSummaryBody', Math.round(MOTOR_BASE_RPM * speedMultiplier))}
                    </div>
                </div>
            `;

            // Show report in modal
            showReportModal(t('reportTitle'), reportHtml);
        }

        // Report modal function
        function showReportModal(title, content) {
            const modal = document.getElementById('warningModal');
            modal.querySelector('.modal-title').textContent = title;
            modal.querySelector('.modal-message').innerHTML = content;
            modal.classList.add('active');
        }

        function startSimulation() {
            // 1. Run Physics Engine (Validates & Calculates Velocities)
            const { isValid, connections } = validateAndCalculate();

            if (!isValid) {
                showModal(t('simCannotStart'));
                return;
            }

            // Check if motor is placed
            if (!motorPosition) {
                showModal(t('motorMissingSimMsg'), '⚠️ ' + t('motorMissing'));
                return;
            }

            // Check if there are any gears
            let hasGears = false;
            for (let b = 0; b < beamCount; b++) if (boardState[b]) for (let h = 0; h < 11; h++) if (boardState[b][h]) hasGears = true;

            if (!hasGears) {
                updateStatus(t('noGearsToRotate'));
                return;
            }

            // Initialize Simulation State
            isRunning = true;
            document.getElementById('toggleRun').innerHTML = `
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" stroke="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>
                <span class="en-content">Stop</span><span class="tr-content">Durdur</span>
            `;

            lastFrameTime = performance.now();

            // Render Stats (Initial State)
            renderSimulationStats();

            // Start Loop
            animationFrameId = requestAnimationFrame(animate);
        }

        function stopSimulation() {
            isRunning = false;
            document.getElementById('toggleRun').innerHTML = `
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" stroke="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                <span class="en-content">Run</span><span class="tr-content">Çalıştır</span>
            `;
            cancelAnimationFrame(animationFrameId);

            // Hide stats panel NO MORE
            // document.getElementById('simulationStats').classList.remove('active');

            // Re-render to show static state (grey background, no dynamics)
            renderSimulationStats();
        }

        function renderSimulationStats() {
            const statsGrid = document.getElementById('statsGrid');
            const statsPanel = document.getElementById('simulationStats');

            const allGears = [];
            let driverItem = null;

            for (let beamIdx = 0; beamIdx < beamCount; beamIdx++) {
                if (!boardState[beamIdx]) continue;

                for (let holeIdx = 0; holeIdx < 11; holeIdx++) {
                    let current = boardState[beamIdx][holeIdx];
                    if (!current) continue;

                    const axleAngle = getAxleAngle(beamIdx, holeIdx);
                    const axleVelocity = getAxleVelocity(beamIdx, holeIdx);
                    const isMotorAxle = motorPosition &&
                        motorPosition.beamIndex === beamIdx &&
                        motorPosition.holeIndex === holeIdx;

                    let layerIdx = 0;
                    while (current) {
                        const item = {
                            beamIndex: beamIdx,
                            holeIndex: holeIdx,
                            gear: current,
                            isMotorAxle,
                            layer: layerIdx,
                            isVirtual: false,
                            angle: axleAngle,
                            velocity: axleVelocity,
                            visualId: `gear_visual_${beamIdx}_${holeIdx}_L${layerIdx}`
                        };
                        allGears.push(item);

                        if (!driverItem && isMotorAxle && current.type !== 'bush') {
                            driverItem = item;
                        }

                        const pointers = current.pointers || (current.hasPointer ? [0] : []);
                        pointers.forEach((pOffset, pIdx) => {
                            allGears.push({
                                beamIndex: beamIdx,
                                holeIndex: holeIdx,
                                gear: {
                                    type: 'tooth',
                                    teeth: 1,
                                    color: '#FF7F00'
                                },
                                isMotorAxle: false,
                                layer: layerIdx,
                                isVirtual: true,
                                pointerIndex: pIdx,
                                angle: axleAngle + pOffset,
                                velocity: axleVelocity,
                                visualId: `pointer_visual_${beamIdx}_${holeIdx}_L${layerIdx}_P${pIdx}`
                            });
                        });

                        current = current.nextLayer;
                        layerIdx++;
                    }
                }
            }

            if (!driverItem) {
                driverItem = allGears.find(item =>
                    !item.isVirtual && item.gear.type !== 'bush'
                ) || null;
            }

            if (allGears.length === 0) {
                statsPanel.classList.remove('active');
                return;
            }
            statsPanel.classList.add('active');

            let html = '';
            const showDynamics = isRunning;
            const driverVelocity = driverItem ? driverItem.velocity : 0;

            allGears.forEach(item => {
                const gear = item.gear;
                if (gear.type === 'bush') return;

                const isDriver = item === driverItem;
                const hasMotor = item.isMotorAxle && !item.isVirtual;
                const isSpinning = showDynamics && Math.abs(item.velocity) > 0.001;
                const activeClass = isSpinning ? 'active-spinning' : (isDriver ? 'driver' : '');

                let dynamicRows = '';
                if (isSpinning) {
                    const motion = describeAxleMotion(item.velocity, driverVelocity);
                    const isCw = item.velocity > 0;
                    const directionText = isCw ? t('directionCw') : t('directionCcw');
                    const directionIcon = isCw ? '↻' : '↺';
                    const dirClass = isCw ? 'cw' : 'ccw';
                    const speedRatio = motion.driven ? motion.speedRatio.toFixed(2) : '0.00';
                    const rpm = Math.round(computeAxleRpm(item.velocity, getSpeedMultiplier()));

                    dynamicRows = `
                        <div class="gear-stat-row">
                            <span class="gear-stat-label">${t('statDirection')}</span>
                            <span class="gear-stat-value ${dirClass}">
                                <span class="rotation-indicator">${directionIcon}</span> ${directionText}
                            </span>
                        </div>
                        <div class="gear-stat-row">
                            <span class="gear-stat-label">${t('statSpeed')}</span>
                            <span class="gear-stat-value">
                                ${speedRatio}x
                                <span style="font-size: 0.8em; color: #64748b; margin-left: 4px;">
                                    (${rpm} RPM)
                                </span>
                            </span>
                        </div>
                    `;
                }

                const role = hasMotor
                    ? '⚡ ' + t('roleMotor')
                    : (isDriver ? '🔧 ' + t('roleDriver') : '⚙️ ' + t('roleFollower'));

                html += `
                    <div class="gear-stat-card ${activeClass}" onclick="highlightGear('${item.visualId}')" style="cursor: pointer;">
                        <div class="gear-stat-header">
                            <div class="gear-stat-color" style="background: ${gear.color}"></div>
                            <span class="gear-stat-name">${gear.type === 'tooth' ? 'Tooth' : gear.teeth + 'T'}</span>
                            <span class="gear-stat-hole">(K${item.beamIndex + 1} D${item.holeIndex + 1}${item.layer > 0 ? ' L' + (item.layer + 1) : ''})</span>
                        </div>
                        <div class="gear-stat-values">
                            <div class="gear-stat-row">
                                <span class="gear-stat-label">${t('statRole')}</span>
                                <span class="gear-stat-value">${role}</span>
                            </div>
                            ${dynamicRows}
                            <div class="gear-stat-row">
                                <span class="gear-stat-label">${t('statAngle')}</span>
                                <span class="gear-stat-value" id="${item.isVirtual ? `angle_pointer_${item.beamIndex}_${item.holeIndex}_L${item.layer}_P${item.pointerIndex}` : `angle_${item.beamIndex}_${item.holeIndex}_L${item.layer}`}">${Math.round(normalizeModulo(item.angle, 360)) % 360}°</span>
                            </div>
                        </div>
                    </div>
                `;
            });

            statsGrid.innerHTML = html;
        }

        function highlightGear(visualId) {
            const key = visualId;

            // Toggle: If same gear clicked again, remove highlight
            if (currentHighlightKey === key) {
                clearHighlight();
                return;
            }

            // Remove previous highlight
            clearHighlight();

            // Find the gear visual element
            const el = document.getElementById(visualId);
            if (el) {
                // Apply yellow glow effect
                el.style.transition = 'filter 0.3s ease';
                el.style.filter = 'drop-shadow(0 0 8px #facc15) drop-shadow(0 0 15px #fbbf24) drop-shadow(0 0 25px #f59e0b)';
                currentHighlight = el;
                currentHighlightKey = key;
            }
        }

        function clearHighlight() {
            if (currentHighlight) {
                currentHighlight.style.filter = '';
                currentHighlight.style.transition = '';
                currentHighlight = null;
                currentHighlightKey = null;
            }
        }

        function updateAngleDisplay() {
            for (let beamIdx = 0; beamIdx < beamCount; beamIdx++) {
                if (boardState[beamIdx]) {
                    for (let holeIdx = 0; holeIdx < 11; holeIdx++) {
                        let gear = boardState[beamIdx][holeIdx];
                        let layerIdx = 0;
                        while (gear) {
                            const axleAngle = getAxleAngle(beamIdx, holeIdx);
                            const angleEl = document.getElementById(`angle_${beamIdx}_${holeIdx}_L${layerIdx}`);
                            if (angleEl) {
                                const normalizedAngle = ((axleAngle % 360) + 360) % 360;
                                angleEl.textContent = `${normalizedAngle.toFixed(0)}°`;
                            }

                            // Update Pointer Angles (Virtual Teeth)
                            const pointers = gear.pointers || (gear.hasPointer ? [0] : []);
                            pointers.forEach((pOffset, pIdx) => {
                                const pAngleEl = document.getElementById(`angle_pointer_${beamIdx}_${holeIdx}_L${layerIdx}_P${pIdx}`);
                                if (pAngleEl) {
                                    const pAngle = (axleAngle + pOffset);
                                    const normPAngle = ((pAngle % 360) + 360) % 360;
                                    pAngleEl.textContent = `${normPAngle.toFixed(0)}°`;
                                }
                            });

                            gear = gear.nextLayer;
                            layerIdx++;
                        }
                    }
                }
            }
        }

        let lastFrameTime = 0;
        function animate(time) {
            if (!isRunning) return;

            const delta = (time - lastFrameTime);
            const safeDelta = Math.min(delta, 50);
            lastFrameTime = time;

            const speedFactor = 0.1;
            const currentSpeedMultiplier = parseFloat(document.getElementById('speedSlider')?.value || 1);

            for (let beamIdx = 0; beamIdx < beamCount; beamIdx++) {
                if (!boardState[beamIdx]) continue;

                for (let holeIdx = 0; holeIdx < 11; holeIdx++) {
                    const gearStack = boardState[beamIdx][holeIdx];
                    if (!gearStack) continue;

                    const axleVelocity = getAxleVelocity(beamIdx, holeIdx);
                    if (axleVelocity !== 0) {
                        const deltaAngle = axleVelocity * currentSpeedMultiplier * speedFactor * safeDelta;
                        setAxleAngle(beamIdx, holeIdx, getAxleAngle(beamIdx, holeIdx) + deltaAngle);
                    }

                    const axleAngle = getAxleAngle(beamIdx, holeIdx);
                    let current = gearStack;
                    let layerIdx = 0;

                    while (current) {
                        const visual = document.getElementById(`gear_visual_${beamIdx}_${holeIdx}_L${layerIdx}`);
                        if (visual) {
                            visual.style.transform = `translate(-50%, -50%) rotate(${axleAngle}deg)`;

                            const pointers = current.pointers || (current.hasPointer ? [0] : []);
                            pointers.forEach((pOffset, pIdx) => {
                                const pointerVisual = document.getElementById(
                                    `pointer_visual_${beamIdx}_${holeIdx}_L${layerIdx}_P${pIdx}`
                                );
                                if (pointerVisual) {
                                    pointerVisual.style.transform =
                                        `translate(-50%, -50%) rotate(${axleAngle + pOffset}deg)`;
                                }
                            });
                        }

                        current = current.nextLayer;
                        layerIdx++;
                    }
                }
            }

            updateAngleDisplay();
            animationFrameId = requestAnimationFrame(animate);
        }

        // Start
        // init(); moved to bottom
