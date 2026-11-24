#!/usr/bin/env bash
set -e

echo "========================================================================"
echo "          RoadGuard Automated System Verification & Demo Walkthrough    "
echo "========================================================================"

echo -e "\n[Step 1/5] Running Code Quality & Static Analysis (oxlint)..."
npm run lint

echo -e "\n[Step 2/5] Running Automated Test Suite (Backend Unit + Supertest API + Frontend RTL)..."
npm run test:all

echo -e "\n[Step 3/5] Running Distributed Topology & Failover Latency Benchmarks..."
node server/benchmark/topologyBenchmark.js

echo -e "\n[Step 4/5] Executing V2I Digital Twin & TraCI Kolkata Corridor Simulation..."
python3 digital_twin/v2i_controller.py

echo -e "\n[Step 5/5] Verifying Production Bundle Compilation (Vite)..."
npm run build

echo -e "\n========================================================================"
echo "                 ALL SYSTEMS OPERATIONAL & VERIFIED (5/5)               "
echo "========================================================================"
echo "Quickstart Commands:"
echo "  - Local Web UI:            npm run dev:full (open http://localhost:5173)"
echo "  - Decentralized Nodes (6): npm run nodes    (ports 4101-4301)"
echo "  - Single-Command Docker:   docker compose up --build"
echo "  - 6-Node Docker Mesh:      docker compose --profile decentralized up --build"
echo "========================================================================"
