targetScope = 'resourceGroup'

@allowed(['eastus2'])
param location string

param namePrefix string
param existingManagedEnvironmentId string = ''
param existingPostgresResourceId string = ''

param acrResourceId string
param acrLoginServer string
param storageAccountResourceId string
param storageAccountName string

param apiImage string
param webImage string

param managedEnvironmentName string
param userAssignedIdentityName string
param migrateJobName string

param apiAppName string
param webAppName string
param ingestWorkerAppName string
param blobDeleteWorkerAppName string

param publicWebOrigin string
param includeApps bool = false

@minValue(0)
@maxValue(2)
param webMinReplicas int = 0

param postgresAdminLogin string

@secure()
param postgresAdminPassword string

@secure()
param betterAuthSecret string

@secure()
param storageConnectionString string

@secure()
param azureOpenAiApiKey string

@secure()
param databaseUrl string

param azureOpenAiEndpoint string
param azureOpenAiApiVersion string = '2025-01-01-preview'
param azureOpenAiChatDeployment string = 'gpt-4o'
param azureOpenAiMiniDeployment string = 'gpt-4.1-mini'
param azureOpenAiEmbeddingDeployment string = 'text-embedding-3-small'

var createNetwork = empty(existingManagedEnvironmentId)
// Private Flexible Server is injected into the new ACA VNet. Do not create one
// when that network is skipped (existing environment); an empty subnet is not private.
var createPostgres = empty(existingPostgresResourceId) && createNetwork
var createEnvironment = empty(existingManagedEnvironmentId)

var acrName = last(split(acrResourceId, '/'))
var storageName = last(split(storageAccountResourceId, '/'))

var vnetName = '${namePrefix}-vnet'
var acaSubnetName = 'aca'
var postgresSubnetName = 'postgres'
var privateDnsZoneName = '${namePrefix}.private.postgres.database.azure.com'
var postgresServerName = '${namePrefix}-pg'

var acaSubnetResourceId = createNetwork ? resourceId('Microsoft.Network/virtualNetworks/subnets', vnetName, acaSubnetName) : ''
var postgresSubnetResourceId = createNetwork ? resourceId('Microsoft.Network/virtualNetworks/subnets', vnetName, postgresSubnetName) : ''

var managedEnvironmentId = createEnvironment ? managedEnvironment.id : existingManagedEnvironmentId
var apiInternalUrl = 'http://${apiAppName}'

var apiSecretDefs = [
  { name: 'database-url', value: databaseUrl }
  { name: 'better-auth-secret', value: betterAuthSecret }
  { name: 'storage-connection-string', value: storageConnectionString }
  { name: 'azure-openai-api-key', value: azureOpenAiApiKey }
]

var apiPlainEnv = [
  { name: 'NODE_ENV', value: 'production' }
  { name: 'PORT', value: '4000' }
  { name: 'BETTER_AUTH_URL', value: publicWebOrigin }
  { name: 'NEXT_PUBLIC_APP_URL', value: publicWebOrigin }
  { name: 'AZURE_STORAGE_CONTAINER_NAME', value: 'documents' }
  { name: 'AZURE_INGEST_QUEUE_NAME', value: 'document-ingest' }
  { name: 'AZURE_INGEST_POISON_QUEUE_NAME', value: 'document-ingest-poison' }
  { name: 'AZURE_BLOB_DELETE_QUEUE_NAME', value: 'blob-delete' }
  { name: 'AZURE_OPENAI_ENDPOINT', value: azureOpenAiEndpoint }
  { name: 'AZURE_OPENAI_API_VERSION', value: azureOpenAiApiVersion }
  { name: 'AZURE_OPENAI_CHAT_DEPLOYMENT', value: azureOpenAiChatDeployment }
  { name: 'AZURE_OPENAI_MINI_DEPLOYMENT', value: azureOpenAiMiniDeployment }
  { name: 'AZURE_OPENAI_EMBEDDING_DEPLOYMENT', value: azureOpenAiEmbeddingDeployment }
  { name: 'TMPDIR', value: '/tmp/rag-scratch' }
]

var apiSecretEnv = [
  { name: 'DATABASE_URL', secretRef: 'database-url' }
  { name: 'BETTER_AUTH_SECRET', secretRef: 'better-auth-secret' }
  { name: 'AZURE_STORAGE_CONNECTION_STRING', secretRef: 'storage-connection-string' }
  { name: 'AZURE_OPENAI_API_KEY', secretRef: 'azure-openai-api-key' }
]

resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' = if (createNetwork) {
  name: vnetName
  location: location
  properties: {
    addressSpace: {
      addressPrefixes: ['10.40.0.0/16']
    }
    subnets: [
      {
        name: acaSubnetName
        properties: {
          addressPrefix: '10.40.0.0/27'
          delegations: [
            {
              name: 'aca-delegation'
              properties: {
                serviceName: 'Microsoft.App/environments'
              }
            }
          ]
        }
      }
      {
        name: postgresSubnetName
        properties: {
          addressPrefix: '10.40.1.0/28'
          delegations: [
            {
              name: 'postgres-delegation'
              properties: {
                serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers'
              }
            }
          ]
        }
      }
    ]
  }
}

resource privateDnsZone 'Microsoft.Network/privateDnsZones@2020-06-01' = if (createPostgres) {
  name: privateDnsZoneName
  location: 'global'
}

resource privateDnsVnetLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2020-06-01' = if (createPostgres && createNetwork) {
  parent: privateDnsZone
  name: '${namePrefix}-pg-link'
  location: 'global'
  properties: {
    registrationEnabled: false
    virtualNetwork: {
      id: vnet.id
    }
  }
}

resource postgresServer 'Microsoft.DBforPostgreSQL/flexibleServers@2026-10-01' = if (createPostgres) {
  name: postgresServerName
  location: location
  sku: {
    name: 'Standard_B1ms'
    tier: 'Burstable'
  }
  properties: {
    version: '16'
    administratorLogin: postgresAdminLogin
    administratorLoginPassword: postgresAdminPassword
    storage: {
      storageSizeGB: 32
      autoGrow: 'Disabled'
    }
    backup: {
      backupRetentionDays: 7
      geoRedundantBackup: 'Disabled'
    }
    highAvailability: {
      mode: 'Disabled'
    }
    authConfig: {
      activeDirectoryAuth: 'Disabled'
      passwordAuth: 'Enabled'
    }
    network: {
      delegatedSubnetResourceId: postgresSubnetResourceId
      privateDnsZoneArmResourceId: privateDnsZone.id
    }
  }
  dependsOn: createNetwork ? [privateDnsVnetLink] : []
}

resource postgresDatabase 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2026-10-01' = if (createPostgres) {
  parent: postgresServer
  name: 'rag_why'
  properties: {
    charset: 'UTF8'
    collation: 'en_US.utf8'
  }
}

resource postgresConfigExtensions 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2026-10-01' = if (createPostgres) {
  parent: postgresServer
  name: 'azure.extensions'
  properties: {
    value: 'vector'
    source: 'user-override'
  }
}

resource postgresConfigSsl 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2026-10-01' = if (createPostgres) {
  parent: postgresServer
  name: 'require_secure_transport'
  properties: {
    value: 'ON'
    source: 'user-override'
  }
}

resource workloadIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: userAssignedIdentityName
  location: location
}

module acrPullAssignment 'acr-pull-role.bicep' = {
  name: 'acr-pull-role'
  scope: resourceGroup(split(acrResourceId, '/')[2], split(acrResourceId, '/')[4])
  params: {
    principalId: workloadIdentity.properties.principalId
    registryName: acrName
  }
}

module storageQueueAssignment 'storage-queue-role.bicep' = {
  name: 'storage-queue-role'
  scope: resourceGroup(split(storageAccountResourceId, '/')[2], split(storageAccountResourceId, '/')[4])
  params: {
    principalId: workloadIdentity.properties.principalId
    storageAccountName: storageName
  }
}

resource managedEnvironment 'Microsoft.App/managedEnvironments@2026-07-01' = if (createEnvironment) {
  name: managedEnvironmentName
  location: location
  properties: {
    vnetConfiguration: {
      infrastructureSubnetId: acaSubnetResourceId
      internal: false
    }
    publicNetworkAccess: 'Enabled'
    zoneRedundant: false
    appLogsConfiguration: {
      destination: 'none'
    }
    workloadProfiles: [
      {
        name: 'Consumption'
        workloadProfileType: 'Consumption'
      }
    ]
    ingressConfiguration: {
      workloadProfileName: 'Consumption'
      requestIdleTimeout: 30
    }
  }
  dependsOn: createNetwork ? [vnet] : []
}

var registryConfig = [
  {
    server: acrLoginServer
    identity: workloadIdentity.id
  }
]

var identityBlock = {
  type: 'UserAssigned'
  userAssignedIdentities: {
    '${workloadIdentity.id}': {}
  }
}

var identitySettings = [
  {
    lifecycle: 'None'
    identity: workloadIdentity.id
  }
]

resource migrateJob 'Microsoft.App/jobs@2026-07-01' = {
  name: migrateJobName
  location: location
  identity: identityBlock
  properties: {
    environmentId: managedEnvironmentId
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Manual'
      replicaTimeout: 1800
      replicaRetryLimit: 0
      manualTriggerConfig: {
        parallelism: 1
        replicaCompletionCount: 1
      }
      registries: registryConfig
      secrets: apiSecretDefs
      identitySettings: identitySettings
    }
    template: {
      containers: [
        {
          name: 'migrate'
          image: apiImage
          command: [
            'node'
            'dist/src/db/migrate.js'
          ]
          env: concat(apiPlainEnv, apiSecretEnv)
          resources: {
            #disable-next-line BCP036
            cpu: '0.5'
            memory: '1Gi'
          }
        }
      ]
    }
  }
  dependsOn: [
    acrPullAssignment
  ]
}

module apps 'apps.bicep' = if (includeApps) {
  name: 'rag-why-apps'
  params: {
    location: location
    managedEnvironmentId: managedEnvironmentId
    apiImage: apiImage
    webImage: webImage
    apiAppName: apiAppName
    webAppName: webAppName
    ingestWorkerAppName: ingestWorkerAppName
    blobDeleteWorkerAppName: blobDeleteWorkerAppName
    apiInternalUrl: apiInternalUrl
    webMinReplicas: webMinReplicas
    storageAccountName: storageAccountName
    workloadIdentityId: workloadIdentity.id
    registryConfig: registryConfig
    identitySettings: identitySettings
    databaseUrl: databaseUrl
    betterAuthSecret: betterAuthSecret
    storageConnectionString: storageConnectionString
    azureOpenAiApiKey: azureOpenAiApiKey
    apiPlainEnv: apiPlainEnv
    apiSecretEnv: apiSecretEnv
  }
  dependsOn: [
    acrPullAssignment
    storageQueueAssignment
  ]
}

output managedEnvironmentId string = managedEnvironmentId
output migrateJobName string = migrateJob.name
output apiInternalUrl string = apiInternalUrl
output userAssignedIdentityId string = workloadIdentity.id
output defaultDomain string = createEnvironment ? managedEnvironment!.properties.defaultDomain : ''