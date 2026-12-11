param location string
param managedEnvironmentId string
param apiImage string
param webImage string
param apiAppName string
param webAppName string
param ingestWorkerAppName string
param blobDeleteWorkerAppName string
param apiInternalUrl string
param webMinReplicas int
param storageAccountName string
param workloadIdentityId string

param registryConfig array
param identitySettings array
param apiPlainEnv array
param apiSecretEnv array

@secure()
param databaseUrl string

@secure()
param betterAuthSecret string

@secure()
param storageConnectionString string

@secure()
param azureOpenAiApiKey string

var identityBlock = {
  type: 'UserAssigned'
  userAssignedIdentities: {
    '${workloadIdentityId}': {}
  }
}

var apiSecretDefs = [
  { name: 'database-url', value: databaseUrl }
  { name: 'better-auth-secret', value: betterAuthSecret }
  { name: 'storage-connection-string', value: storageConnectionString }
  { name: 'azure-openai-api-key', value: azureOpenAiApiKey }
]

var webPlainEnv = [
  { name: 'NODE_ENV', value: 'production' }
  { name: 'HOSTNAME', value: '0.0.0.0' }
  { name: 'PORT', value: '3000' }
  { name: 'API_INTERNAL_URL', value: apiInternalUrl }
]

resource apiApp 'Microsoft.App/containerApps@2026-07-01' = {
  name: apiAppName
  location: location
  identity: identityBlock
  properties: {
    environmentId: managedEnvironmentId
    workloadProfileName: 'Consumption'
    configuration: {
      registries: registryConfig
      secrets: apiSecretDefs
      identitySettings: identitySettings
      ingress: {
        external: false
        targetPort: 4000
        transport: 'auto'
        allowInsecure: true
      }
    }
    template: {
      scale: {
        minReplicas: 1
        maxReplicas: 2
      }
      containers: [
        {
          name: 'api'
          image: apiImage
          command: [
            'node'
            'dist/src/server.js'
          ]
          env: concat(apiPlainEnv, apiSecretEnv)
          resources: {
            #disable-next-line BCP036
            cpu: '0.5'
            memory: '1Gi'
          }
          probes: [
            {
              type: 'Liveness'
              httpGet: {
                path: '/api/health'
                port: 4000
              }
              initialDelaySeconds: 10
              periodSeconds: 10
            }
            {
              type: 'Readiness'
              httpGet: {
                path: '/api/health'
                port: 4000
              }
              initialDelaySeconds: 5
              periodSeconds: 10
            }
          ]
        }
      ]
    }
  }
}

resource webApp 'Microsoft.App/containerApps@2026-07-01' = {
  name: webAppName
  location: location
  identity: identityBlock
  properties: {
    environmentId: managedEnvironmentId
    workloadProfileName: 'Consumption'
    configuration: {
      registries: registryConfig
      identitySettings: identitySettings
      ingress: {
        external: true
        targetPort: 3000
        transport: 'auto'
        allowInsecure: false
      }
    }
    template: {
      scale: {
        minReplicas: webMinReplicas
        maxReplicas: 2
      }
      containers: [
        {
          name: 'web'
          image: webImage
          env: webPlainEnv
          resources: {
            #disable-next-line BCP036
            cpu: '0.5'
            memory: '1Gi'
          }
          probes: [
            {
              type: 'Liveness'
              httpGet: {
                path: '/sign-in'
                port: 3000
              }
              initialDelaySeconds: 15
              periodSeconds: 10
            }
            {
              type: 'Readiness'
              httpGet: {
                path: '/sign-in'
                port: 3000
              }
              initialDelaySeconds: 5
              periodSeconds: 10
            }
          ]
        }
      ]
    }
  }
}

resource ingestWorker 'Microsoft.App/containerApps@2026-07-01' = {
  name: ingestWorkerAppName
  location: location
  identity: identityBlock
  properties: {
    environmentId: managedEnvironmentId
    workloadProfileName: 'Consumption'
    configuration: {
      registries: registryConfig
      secrets: apiSecretDefs
      identitySettings: identitySettings
    }
    template: {
      scale: {
        minReplicas: 0
        maxReplicas: 3
        rules: [
          {
            name: 'document-ingest-queue'
            azureQueue: {
              accountName: storageAccountName
              queueName: 'document-ingest'
              queueLength: 1
              identity: workloadIdentityId
            }
          }
        ]
      }
      containers: [
        {
          name: 'ingest'
          image: apiImage
          command: [
            'node'
            'dist/src/worker.js'
          ]
          env: concat(apiPlainEnv, apiSecretEnv)
          resources: {
            #disable-next-line BCP036
            cpu: '1.0'
            memory: '2Gi'
          }
        }
      ]
    }
  }
}

resource blobDeleteWorker 'Microsoft.App/containerApps@2026-07-01' = {
  name: blobDeleteWorkerAppName
  location: location
  identity: identityBlock
  properties: {
    environmentId: managedEnvironmentId
    workloadProfileName: 'Consumption'
    configuration: {
      registries: registryConfig
      secrets: apiSecretDefs
      identitySettings: identitySettings
    }
    template: {
      scale: {
        minReplicas: 0
        maxReplicas: 3
        rules: [
          {
            name: 'blob-delete-queue'
            azureQueue: {
              accountName: storageAccountName
              queueName: 'blob-delete'
              queueLength: 1
              identity: workloadIdentityId
            }
          }
        ]
      }
      containers: [
        {
          name: 'blob-delete'
          image: apiImage
          command: [
            'node'
            'dist/src/blob-worker.js'
          ]
          env: concat(apiPlainEnv, apiSecretEnv)
          resources: {
            #disable-next-line BCP036
            cpu: '1.0'
            memory: '2Gi'
          }
        }
      ]
    }
  }
}
