import { Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';

/**
 * Stateful resources: VPC, RDS PostgreSQL and the secrets PULSE needs.
 * Termination protection is on, the database has deletion protection, and secrets whose loss would lose data are retained.
 */
export class PulseDataStack extends Stack {
  readonly vpc: ec2.Vpc;
  readonly db: rds.DatabaseInstance;
  readonly appSecurityGroup: ec2.SecurityGroup;
  readonly appDbSecret: secretsmanager.Secret;
  readonly fieldKeySecret: secretsmanager.Secret;
  readonly initialPasswordSecret: secretsmanager.Secret;

  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    const arm = ec2.MachineImage.latestAmazonLinux2023({ cpuType: ec2.AmazonLinuxCpuType.ARM_64, cachedInContext: true });
    // A t4g.micro NAT instance (~$6/month) instead of a NAT gateway (~$33/month). Not a nano: its 512 MB ran out
    // of memory installing iptables on first boot, which left the NAT unconfigured. It only carries the server's
    // outbound traffic (OS and Python packages, AWS APIs, the public-holiday feed), never user traffic.
    // OUTBOUND_ONLY leaves its security group with no inbound rules, so the VPC must be allowed in explicitly,
    // or the private subnets' traffic is dropped at the NAT.
    const nat = ec2.NatProvider.instanceV2({
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
      machineImage: arm,
      defaultAllowedTraffic: ec2.NatTrafficDirection.OUTBOUND_ONLY,
    });

    // Public subnets hold only the NAT instance. The app server is private (reached by CloudFront through a
    // VPC origin), and the database subnets have no internet route at all.
    this.vpc = new ec2.Vpc(this, 'Vpc', {
      ipAddresses: ec2.IpAddresses.cidr('10.40.0.0/16'),
      maxAzs: 2,
      natGateways: 1,
      natGatewayProvider: nat,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'app', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
        { name: 'db', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
      gatewayEndpoints: { S3: { service: ec2.GatewayVpcEndpointAwsService.S3 } },
    });
    // NAT setup runs from user data on first boot only, so a new logical ID makes CloudFormation build a fresh
    // instance (instead of resizing the broken one in place).
    for (const [i, subnet] of this.vpc.publicSubnets.entries()) {
      const inst = subnet.node.tryFindChild('NatInstance') as ec2.Instance | undefined;
      (inst?.node.defaultChild as ec2.CfnInstance | undefined)?.overrideLogicalId(`NatInstanceMicro${i + 1}`);
    }
    nat.connections.allowFrom(ec2.Peer.ipv4(this.vpc.vpcCidrBlock), ec2.Port.allTraffic(), 'Outbound traffic from the VPC');

    this.appSecurityGroup = new ec2.SecurityGroup(this, 'AppSg', {
      vpc: this.vpc,
      description: 'PULSE app server - HTTP from the CloudFront VPC origin only',
      allowAllOutbound: true,
    });
    // CloudFront reaches the instance through a service-managed network interface inside this VPC.
    // CloudFront VPC origin traffic reaches the server from CloudFront's origin-facing addresses, not from inside
    // the VPC, so the VPC CIDR does not let it in (requests time out with 504s).
    const cloudFront = ec2.PrefixList.fromLookup(this, 'CloudFrontOriginFacing', {
      prefixListName: 'com.amazonaws.global.cloudfront.origin-facing',
    });
    this.appSecurityGroup.addIngressRule(ec2.Peer.prefixList(cloudFront.prefixListId), ec2.Port.tcp(80), 'CloudFront VPC origin');

    const dbSecurityGroup = new ec2.SecurityGroup(this, 'DbSg', {
      vpc: this.vpc,
      description: 'PULSE PostgreSQL - from the app server only',
      allowAllOutbound: false,
    });
    dbSecurityGroup.addIngressRule(this.appSecurityGroup, ec2.Port.tcp(5432), 'PULSE app server');

    this.db = new rds.DatabaseInstance(this, 'Db', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.of('16', '16') }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
      vpc: this.vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [dbSecurityGroup],
      // Master user: used only by the server's setup script to create the app role and database.
      credentials: rds.Credentials.fromGeneratedSecret('postgres', { secretName: 'pulse/db-master' }),
      multiAz: false,
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      storageType: rds.StorageType.GP3,
      storageEncrypted: true,
      publiclyAccessible: false,
      backupRetention: Duration.days(7),
      preferredBackupWindow: '07:00-07:30',          // 2-2:30 am US Eastern (standard time)
      preferredMaintenanceWindow: 'sun:08:00-sun:08:30',
      autoMinorVersionUpgrade: true,
      copyTagsToSnapshot: true,
      deletionProtection: true,
      removalPolicy: RemovalPolicy.SNAPSHOT,
      cloudwatchLogsExports: ['postgresql'],
      cloudwatchLogsRetention: logs.RetentionDays.ONE_MONTH,
    });

    // Password for the 'pulse' app role. Alphanumeric so it is safe inside a connection URL.
    this.appDbSecret = new secretsmanager.Secret(this, 'AppDbSecret', {
      secretName: 'pulse/db-app',
      description: 'PULSE application database user',
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username: 'pulse' }),
        generateStringKey: 'password',
        excludePunctuation: true,
        passwordLength: 32,
      },
    });

    // Encrypts SSN last 4 at rest. Losing it makes stored values unreadable, so it is never deleted with the stack.
    this.fieldKeySecret = new secretsmanager.Secret(this, 'FieldKeySecret', {
      secretName: 'pulse/field-key',
      description: 'PULSE field-level encryption key (SSN last 4). Do not delete or change.',
      generateSecretString: { excludePunctuation: true, passwordLength: 48 },
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // Replaces the published default password (README) on the AWS database. Read it in the Secrets Manager
    // console for the first admin sign-in; PULSE then forces a password change.
    this.initialPasswordSecret = new secretsmanager.Secret(this, 'InitialPasswordSecret', {
      secretName: 'pulse/initial-default-password',
      description: 'PULSE default password for accounts that have not set their own yet',
      generateSecretString: { excludePunctuation: true, passwordLength: 16 },
    });
  }
}
