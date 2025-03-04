#!/bin/bash

# Define your Docker container name or identifier
CONTAINER_NAME="sandbox-aztec-1"

# Function to check if the container is running
is_container_running() {
  # This checks for a running container with the given name.
  # Adjust the command according to your Docker setup.
  if docker ps --filter "name=${CONTAINER_NAME}" --filter "status=running" | grep -q "${CONTAINER_NAME}"; then
    return 0  # running
  else
    return 1  # not running
  fi
}

# Initial startup: ensure Docker sandbox is running
echo "Ensuring Docker sandbox is running..."
# Example: start the container or use your specific command 
# (uncomment and adapt as necessary)
# docker start ${CONTAINER_NAME} || docker run -d --name ${CONTAINER_NAME} your_image

# Main loop: monitor the Docker container and redeploy if needed
while true; do
  if ! is_container_running; then
    echo "Container ${CONTAINER_NAME} is not running. Restarting sandbox and redeploying..."
    
    # Restart or start your Docker sandbox as needed
    # Example: stop, remove, and restart the container
    docker rm -f ${CONTAINER_NAME} 2>/dev/null
    # Adjust this to the command you use to start the Aztec sandbox
    VERSION=0.76.1 aztec start --sandbox &

    # Give Docker some time to initialize
    sleep 30

    # Now run your Node script
    echo "Starting contract deployer script..."
    cd ~/contract-deployer || exit
    node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ../contract-deployer/index.ts

    # Wait for index.ts to complete and then run serve.ts
    echo "Starting serve script..."
    node --loader ts-node/esm --experimental-specifier-resolution=node --no-warnings ../contract-deployer/serve.ts &
  else
    echo "Container ${CONTAINER_NAME} is running. Checking again in 60 seconds..."
  fi
  
  # Wait before checking again
  sleep 600
done
