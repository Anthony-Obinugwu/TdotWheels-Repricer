# Use Microsoft's official Playwright image
# This specific version comes with Node 20 and all browser dependencies pre-installed
FROM mcr.microsoft.com/playwright:v1.43.0-jammy

# Set nomenclature as per user request
LABEL project="TDotWheels Repricer"
LABEL component="tdwr"

# Create app directory
WORKDIR /usr/src/app

# Copy package files first for better layer caching
COPY package*.json ./

# Install dependencies
RUN npm install

# Copy rest of the application code
COPY . .

# Expose the port (DO App Platform will use process.env.PORT)
EXPOSE 3001

# Default command (starts the web service)
CMD [ "npm", "start" ]
