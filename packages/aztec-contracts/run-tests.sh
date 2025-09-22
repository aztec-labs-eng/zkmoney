#!/bin/bash

# Run necessary tests to check if the code is working as expected

set -e  # Exit on any error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Default exclude options
EXCLUDE_CONTRACT_SERVICE=false
EXCLUDE_ZK_PASSPORT=false
USE_LOCAL_ARTIFACT=${USE_LOCAL_ARTIFACT:-"false"}

# Parse command line arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        --exclude-contract-service)
            EXCLUDE_CONTRACT_SERVICE=true
            shift
            ;;
        --exclude-zk-passport)
            EXCLUDE_ZK_PASSPORT=true
            shift
            ;;
        --exclude-contract-service,zk-passport|--exclude-zk-passport,contract-service)
            EXCLUDE_CONTRACT_SERVICE=true
            EXCLUDE_ZK_PASSPORT=true
            shift
            ;;
        --use-local-artifacts)
            USE_LOCAL_ARTIFACT="true"
            shift
            ;;
        --use-remote-artifacts)
            USE_LOCAL_ARTIFACT="false"
            shift
            ;;
        -h|--help)
            echo "Usage: $0 [OPTIONS]"
            echo "Options:"
            echo "  --exclude-contract-service    Skip contract service tests (also skips testnet PXE)"
            echo "  --exclude-zk-passport         Skip zkPassport tests"
            echo "  --use-local-artifacts         Use local contract artifacts instead of remote ones"
            echo "  --use-remote-artifacts        Use remote contract artifacts (default)"
            echo "  -h, --help                    Show this help message"
            exit 0
            ;;
        *)
            echo "Unknown option: $1"
            echo "Use -h or --help for usage information"
            exit 1
            ;;
    esac
done

# Function to print colored output
print_status() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

print_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

print_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# Print exclude status
if [ "$EXCLUDE_CONTRACT_SERVICE" = true ]; then
    print_warning "Contract service tests will be excluded (testnet PXE will be skipped)"
fi
if [ "$EXCLUDE_ZK_PASSPORT" = true ]; then
    print_warning "zkPassport tests will be excluded"
fi
if [ "$USE_LOCAL_ARTIFACT" = "true" ]; then
    print_warning "Using local contract artifacts"
else
    print_warning "Using remote contract artifacts"
fi

# Function to cleanup background processes
cleanup() {
    print_status "Cleaning up background processes..."
    
    # Stop Aztec processes
    pkill -f "aztec start" || true
    
    # Stop any running Aztec Docker containers
    docker ps --filter "name=aztec-start" --format "{{.ID}}" | xargs -r docker stop || true
    docker ps --filter "name=aztec-start" --format "{{.ID}}" | xargs -r docker rm || true
    
    # Kill the email registry backend process
    pkill -f "bun run app.ts" || true
    pkill -f "tsx app.ts" || true
    
    # Kill any other remaining background processes
    jobs -p | xargs -r kill || true
    
    print_success "Cleanup completed"
}

# Set up trap to cleanup on exit
trap cleanup EXIT

# Function to check if a port is available
check_port() {
    local port=$1
    if lsof -Pi :"$port" -sTCP:LISTEN -t >/dev/null 2>&1; then
        print_warning "Port $port is already in use. Attempting to kill existing process..."
        lsof -ti :"$port" | xargs kill -9 2>/dev/null || true
        sleep 2
    fi
}

# Function to clean up existing Aztec containers
cleanup_aztec_containers() {
    print_status "Cleaning up existing Aztec containers..."
    docker ps --filter "name=aztec-start" --format "{{.ID}}" | xargs -r docker stop 2>/dev/null || true
    docker ps --filter "name=aztec-start" --format "{{.ID}}" | xargs -r docker rm 2>/dev/null || true
    sleep 2
}

# Function to wait for a service to be ready on a port
wait_for_port() {
    local port=$1
    local service_name=$2
    local max_attempts=30
    local attempt=1
    
    print_status "Waiting for $service_name to be ready on port $port..."
    
    # First wait for port to be listening
    while [ $attempt -le $max_attempts ]; do
        if lsof -Pi :"$port" -sTCP:LISTEN -t >/dev/null 2>&1; then
            print_status "Port $port is listening, waiting 10 seconds for service to be ready..."
            break
        fi
        sleep 2
        attempt=$((attempt + 1))
    done
    
    if [ $attempt -gt $max_attempts ]; then
        print_error "$service_name failed to start listening on port $port after $max_attempts attempts"
        return 1
    fi
    
    # Wait 10 seconds for the service to be fully ready
    sleep 10
    print_success "$service_name is ready on port $port"
    return 0
}

# Function to stop a specific PXE process
stop_pxe() {
    local port=$1
    local service_name=$2
    
    print_status "Stopping $service_name on port $port..."
    
    # Stop Docker containers associated with this port
    local containers
    containers=$(docker ps --filter "publish=$port" --format "{{.ID}}" 2>/dev/null || true)
    if [ -n "$containers" ]; then
        echo "$containers" | xargs docker stop 2>/dev/null || true
        echo "$containers" | xargs docker rm 2>/dev/null || true
        print_success "Docker containers for $service_name stopped"
    fi
    
    # Also try to kill any processes using the port (for non-Docker processes)
    local pids
    pids=$(lsof -ti :"$port" 2>/dev/null || true)
    if [ -n "$pids" ]; then
        echo "$pids" | xargs kill -9 2>/dev/null || true
        print_success "Processes for $service_name stopped"
    fi
    
    # Wait for the port to be fully released
    print_status "Waiting for port $port to be fully released..."
    sleep 5
    
    # Additional check to ensure port is free
    local max_wait=30
    local wait_count=0
    while [ $wait_count -lt $max_wait ]; do
        if ! lsof -Pi :"$port" -sTCP:LISTEN -t >/dev/null 2>&1; then
            print_success "Port $port is now free"
            break
        fi
        print_status "Port $port still in use, waiting 2 more seconds... ($((wait_count + 1))/$max_wait)"
        sleep 2
        wait_count=$((wait_count + 1))
    done
    
    if [ $wait_count -eq $max_wait ]; then
        print_warning "Port $port may still be in use after waiting"
    fi
}

# Check if required tools are available
check_requirements() {
    print_status "Checking requirements..."
    
    if ! command -v aztec &> /dev/null; then
        print_error "aztec CLI is not installed. Please install it first:"
        print_error "bash -i <(curl -s https://install.aztec.network)"
        exit 1
    fi
    
    if ! command -v curl &> /dev/null; then
        print_error "curl is not installed. Please install it first."
        exit 1
    fi
    
    # Check if Docker is running
    if ! docker info >/dev/null 2>&1; then
        print_error "Docker is not running. Please start Docker Desktop or the Docker daemon first."
        exit 1
    fi
    
    # Clean up existing Aztec containers
    cleanup_aztec_containers
    
    # Check and clear ports that might be in use
    check_port 8080
    check_port 8081
    check_port 8082
    check_port 40400
    check_port 40401
    check_port 40402
    check_port 12345
    
    print_success "All requirements met"
}

# Get Aztec version from environment or use default
AZTEC_VERSION=${AZTEC_VERSION:-"2.0.3"}
print_status "Using Aztec version: $AZTEC_VERSION"

# Check requirements
check_requirements

# Start email registry backend first (needed for all tests)
print_status "Starting email registry backend..."
cd ../backend/email-registry
bun install
SILENT_MODE=true bun run app.ts &
EMAIL_REGISTRY_PID=$!
print_status "Email registry backend started with PID: $EMAIL_REGISTRY_PID"

# Wait for email registry to be ready
print_status "Waiting for email registry backend to be ready..."
sleep 5

# Navigate back to the aztec-contracts directory for running tests
cd ../../aztec-contracts

# ----- PHASE 1: Run Sandbox -----

# Start Aztec Sandbox at port 8080
print_status "Starting Aztec Sandbox at port 8080..."
VERSION=$AZTEC_VERSION LOG_LEVEL=silent aztec start --sandbox &
AZTEC_SANDBOX_PID=$!
print_status "Aztec Sandbox started with PID: $AZTEC_SANDBOX_PID"

# Wait for sandbox to be ready
print_status "Waiting for Aztec Sandbox to be ready..."
sleep 45

# Check if sandbox is running
if ! kill -0 $AZTEC_SANDBOX_PID 2>/dev/null; then
    print_error "Aztec Sandbox failed to start"
    exit 1
fi

# Function to run a test and handle errors
run_test() {
    local test_name="$1"
    local test_file="$2"
    
    print_status "Running $test_name..."
    # Run test with console logs suppressed but test results visible
    if USE_LOCAL_ARTIFACT=$USE_LOCAL_ARTIFACT HIDE_CONSOLE_LOGS=true pnpm test -- "$test_file"; then
        print_success "$test_name completed successfully"
    else
        print_error "$test_name failed"
        return 1
    fi
}

# ===== PHASE 2: Run Contract Service Test with Testnet PXE (if not excluded) =====
if [ "$EXCLUDE_CONTRACT_SERVICE" = false ]; then
    print_status "=== PHASE 2: Running Contract Service Test with Testnet PXE ==="

    # Start PXE on Testnet at port 8082
    print_status "Starting PXE on Testnet at port 8082..."
    VERSION=$AZTEC_VERSION LOG_LEVEL=silent aztec start --port 8082 --pxe --pxe.nodeUrl=https://aztec-alpha-testnet-fullnode.zkv.xyz --l1-chain-id 11155111 --l1-rpc-urls=https://eth-sepolia.public.blastapi.io &
    AZTEC_PXE_TESTNET_PID=$!
    print_status "Testnet PXE started with PID: $AZTEC_PXE_TESTNET_PID"

    # Wait for testnet PXE to be ready
    wait_for_port 8082 "Testnet PXE"

    # Run contract service test
    print_status "Running contract service tests..."
    run_test "Contract Service Tests" "contractServiceTestnet.test.ts"

    # Stop testnet PXE
    stop_pxe 8082 "Testnet PXE"
else
    print_status "=== PHASE 2: Skipping Contract Service Tests (excluded) ==="
fi

# ===== PHASE 3: Run All Other Tests with Sandbox =====
print_status "=== PHASE 3: Running All Other Tests with Sandbox ==="

# Start second PXE on Sandbox at port 8081
print_status "Starting second PXE on Sandbox at port 8081..."
VERSION=$AZTEC_VERSION LOG_LEVEL=silent aztec start --port 8081 --pxe --pxe.nodeUrl=http://host.docker.internal:8080/  --pxe.proverEnabled=false &
AZTEC_PXE_SANDBOX_PID=$!
print_status "Second PXE - Sandbox started with PID: $AZTEC_PXE_SANDBOX_PID"

# Wait for second PXE to be ready
wait_for_port 8081 "Second Sandbox PXE"

# Run all other tests in the same order as CI (excluding specified tests)
print_status "Running email registry tests..."
run_test "Email Registry Tests" "emailRegistry.test.ts"

print_status "Running email registry obsidion account tests..."
run_test "Email Registry Obsidion Account Tests" "emailRegistryObsidionAccount.test.ts"

print_status "Running account email tests..."
run_test "Account Email Tests" "accountEmail.test.ts"

# Run zkPassport tests only if not excluded
if [ "$EXCLUDE_ZK_PASSPORT" = false ]; then
    print_status "Running identity registry tests..."
    run_test "Identity Registry Tests" "identityRegistry.test.ts"
    
    print_status "Running zkPassport helper tests..."
    run_test "ZkPassport Helper Tests" "zkPassportHelper.test.ts"
else
    print_status "Skipping zkPassport tests (identity registry and zkPassport helper excluded)"
fi

print_status "Running obsidion tests..."
run_test "Obsidion Tests" "obsidion.test.ts"

print_status "Running Webauthn Module tests..."
run_test "Webauthn Module Tests" "webauthn.test.ts"

print_status "Running token service tests..."
run_test "Token Service Tests" "tokenService.test.ts"

print_status "Running burner escrow tests..."
run_test "Burner Escrow Tests" "escrow_ac_hp.test.ts"

print_status "Running two PXE escrow tests..."
run_test "Two PXE Escrow Tests" "escrow_ac_two_pxe.test.ts"

print_status "Running pay to email service tests..."
run_test "Pay to Email Service Tests" "paytoEmailService.test.ts"

print_success "All tests completed successfully!"
print_status "Cleaning up background processes..."