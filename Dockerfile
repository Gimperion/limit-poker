# Use Node alpine image
FROM node:20-alpine

# Set working directory
WORKDIR /app

# Copy package files first to cache layers
COPY package*.json ./

# Install dependencies
RUN npm install

# Copy the rest of the application
COPY . .

# Expose Vite dev server port
EXPOSE 3000

# Run Vite in host mode so the container port is accessible on the host machine
# TODO(security): Listening on 0.0.0.0 is required inside the container to expose the application to the host machine via port forwarding, but access is restricted to the host's localhost through docker-compose mapping.
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0", "--port", "3000"]
